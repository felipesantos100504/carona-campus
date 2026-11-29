// Cadastra os dados de exemplo (scripts/dados-exemplo.mjs) no Firebase:
// contas de demonstração no Authentication (já verificadas), perfis, caronas,
// pedidos de vaga e avaliações no Firestore.
//
// Rodar:  npm run popular
// Requer a chave de conta de serviço em ./chave-servico.json
// (Console > Configurações do projeto > Contas de serviço > Gerar nova chave privada).
// A chave dá acesso total ao projeto: ela está no .gitignore e não deve ir para o GitHub.
//
// Pode ser rodado de novo e volta a demonstração ao estado inicial: antes de
// gravar, apaga o que as contas de demonstração criaram nos testes (caronas
// publicadas, pedidos de vaga e avaliações entre elas). Documentos de contas
// reais não são apagados.
import { existsSync, readFileSync } from 'node:fs';

import { cert, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

import { avaliacoes, caronas, reservas, SENHA_DEMO, usuarios } from './dados-exemplo.mjs';

const SEM_DATA_FINAL = '9999-12-31T23:59:59.999Z';

function iniciar() {
  const emulador = process.env.FIRESTORE_EMULATOR_HOST;
  if (emulador) return initializeApp({ projectId: process.env.GCLOUD_PROJECT || 'demo-carona-campus' });
  if (!existsSync('chave-servico.json')) {
    console.error('Arquivo chave-servico.json não encontrado. Veja as instruções no topo deste script.');
    process.exit(1);
  }
  return initializeApp({ credential: cert(JSON.parse(readFileSync('chave-servico.json', 'utf8'))) });
}

/** Mesma normalização do app (src/data/cidades.ts): sem acentos e em minúsculas. */
const normalizar = (t) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

const app = iniciar();
const auth = getAuth(app);
const db = getFirestore(app);
const agora = new Date().toISOString();

// 1. Contas de demonstração (e-mail já verificado).
for (const u of usuarios) {
  const dados = { email: u.email, password: SENHA_DEMO, displayName: u.nome, emailVerified: true };
  try {
    await auth.updateUser(u.id, dados);
  } catch {
    await auth.createUser({ uid: u.id, ...dados });
  }
}
console.log(`✔ ${usuarios.length} contas de demonstração`);

// 2. Limpeza: apaga o que as contas de demonstração criaram nos ensaios, para
// a apresentação começar do zero (pedido pendente, viagem para avaliar...).
// Só entra o que envolve apenas contas de demonstração.
const ids = usuarios.map((u) => u.id);
const ehDemo = (id) => ids.includes(id);
const paraApagar = [
  ...(await db.collection('caronas').where('motoristaId', 'in', ids).get()).docs,
  ...(await db.collection('reservas').where('passageiroId', 'in', ids).get()).docs.filter((d) =>
    ehDemo(d.get('motoristaId')),
  ),
  ...(await db.collection('avaliacoes').where('autorId', 'in', ids).get()).docs.filter((d) =>
    ehDemo(d.get('avaliadoId')),
  ),
];
const escritor = db.bulkWriter();
for (const d of paraApagar) escritor.delete(d.ref);
await escritor.close();
console.log(`✔ ${paraApagar.length} documentos antigos das contas de demonstração apagados (inclusive os dos testes)`);

const lote = db.batch();

// 3. Perfis públicos.
for (const u of usuarios) {
  lote.set(db.doc(`usuarios/${u.id}`), {
    nome: u.nome,
    cidade: u.cidade,
    ...(u.bio ? { bio: u.bio } : {}),
    ...(u.fotoUri ? { fotoUri: u.fotoUri } : {}),
    membroDesde: agora,
  });
}

// 4. Caronas, já com as vagas ocupadas pelas reservas confirmadas.
for (const c of caronas) {
  const confirmadas = reservas.filter((r) => r.caronaId === c.id && r.status === 'confirmada').length;
  const recorrente = !!c.diasSemana?.length;
  lote.set(db.doc(`caronas/${c.id}`), {
    motoristaId: c.motoristaId,
    origem: c.origem,
    destino: c.destino,
    paradas: c.paradas,
    ...(c.pontoEmbarque ? { pontoEmbarque: c.pontoEmbarque } : {}),
    ...(c.pontos?.length ? { pontos: c.pontos } : {}),
    trajeto: [c.origem, ...c.paradas, c.destino].map(normalizar),
    primeiraSaida: c.primeiraSaida,
    validaAte: recorrente ? SEM_DATA_FINAL : c.primeiraSaida,
    vagasTotais: c.vagasTotais,
    vagasDisponiveis: c.vagasTotais - confirmadas,
    valorPorVaga: c.valorPorVaga,
    ...(c.observacoes ? { observacoes: c.observacoes } : {}),
    ...(recorrente ? { recorrencia: { diasSemana: c.diasSemana } } : {}),
    ...(c.textoOriginal ? { textoOriginal: c.textoOriginal } : {}),
    criadaEm: agora,
  });
}

// 5. Pedidos de vaga.
for (const r of reservas) {
  const carona = caronas.find((c) => c.id === r.caronaId);
  lote.set(db.doc(`reservas/${r.caronaId}_${r.passageiroId}`), {
    caronaId: r.caronaId,
    passageiroId: r.passageiroId,
    motoristaId: carona.motoristaId,
    status: r.status,
    // Os mesmos campos que o app grava em cada mudança de status.
    ...(r.motivo ? { motivo: r.motivo } : {}),
    ...(r.status === 'confirmada' || r.status === 'recusada' ? { respondidaEm: agora } : {}),
    ...(r.status === 'cancelada' ? { canceladaEm: agora } : {}),
    criadaEm: agora,
  });
}

// 6. Avaliações.
for (const a of avaliacoes) {
  lote.set(db.doc(`avaliacoes/${a.reservaId}_${a.autorId}`), {
    reservaId: a.reservaId,
    caronaId: a.reservaId.split('_')[0],
    autorId: a.autorId,
    avaliadoId: a.avaliadoId,
    nota: a.nota,
    criadaEm: agora,
  });
}

await lote.commit();
console.log(`✔ ${usuarios.length} perfis, ${caronas.length} caronas, ${reservas.length} reservas, ${avaliacoes.length} avaliações`);
console.log('Senha das contas de demonstração: veja SENHA_DEMO em scripts/dados-exemplo.mjs');
process.exit(0);
