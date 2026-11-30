// Servidor da versão web publicada do Carona Campus (ADR-0007, revisão de 30/11).
// - Serve os arquivos de dist/, gerados por:
//     EXPO_PUBLIC_OPENAI_API_KEY= EXPO_PUBLIC_OPENAI_URL=/api/openai npx expo export --platform web
// - Repassa POST /api/openai para a OpenAI com a chave do .env, para que a
//   chave não fique dentro do JavaScript público.
// Uso: npm run web:servidor (PORTA=8787 e HOST=0.0.0.0 por padrão).
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(RAIZ, 'dist');
const PORTA = Number(process.env.PORTA || 8787);
const HOST = process.env.HOST || '0.0.0.0';
const env = Object.fromEntries(
  readFileSync(path.join(RAIZ, '.env'), 'utf8')
    .split('\n')
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
);
const CHAVE = env.EXPO_PUBLIC_OPENAI_API_KEY;
const MODELO = env.EXPO_PUBLIC_OPENAI_MODEL || 'gpt-5.4-mini';
const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.ico': 'image/x-icon', '.ttf': 'font/ttf', '.svg': 'image/svg+xml', '.map': 'application/json' };

// Limite simples de uso da IA: 40 chamadas por minuto, somando todo mundo.
let janela = 0, usadas = 0;
function dentroDoLimite() {
  const agora = Math.floor(Date.now() / 60000);
  if (agora !== janela) { janela = agora; usadas = 0; }
  return ++usadas <= 40;
}

// Para a apresentação: simula a IA fora do ar ou respondendo fora do formato.
//   /api/ia-falha?modo=erro     -> a IA responde com erro (503)
//   /api/ia-falha?modo=formato  -> a IA responde um texto que não é o JSON esperado
//   /api/ia-falha?modo=normal   -> volta ao normal
let modoFalha = 'normal';

async function ia(req, res) {
  const responder = (status, corpo) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(corpo); };
  if (modoFalha === 'erro') return responder(503, '{"error":"falha simulada"}');
  if (modoFalha === 'formato') return responder(200, JSON.stringify({ choices: [{ message: { content: 'Desculpe, não entendi o pedido.' } }] }));
  if (req.method !== 'POST') return responder(405, '{"error":"use POST"}');
  if (!CHAVE) return responder(503, '{"error":"sem chave"}');
  if (!dentroDoLimite()) return responder(429, '{"error":"muitas chamadas, aguarde"}');
  let bruto = '';
  for await (const parte of req) { bruto += parte; if (bruto.length > 20000) return responder(413, '{"error":"texto grande demais"}'); }
  let pedido;
  try { pedido = JSON.parse(bruto); } catch { return responder(400, '{"error":"JSON inválido"}'); }
  // Só o que o app usa segue adiante; o modelo é sempre o do .env.
  const corpo = JSON.stringify({ model: MODELO, messages: pedido.messages, response_format: pedido.response_format, max_completion_tokens: 1500 });
  try {
    const r = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${CHAVE}` },
      body: corpo,
      signal: AbortSignal.timeout(20000),
    });
    responder(r.status, await r.text());
  } catch (e) {
    responder(502, JSON.stringify({ error: String(e?.message || e) }));
  }
}

http
  .createServer((req, res) => {
    const caminho = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (caminho === '/api/openai') return ia(req, res);
    if (caminho === '/api/ia-falha') {
      const modo = new URL(req.url, 'http://x').searchParams.get('modo');
      if (['erro', 'formato', 'normal'].includes(modo)) modoFalha = modo;
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(`IA no modo: ${modoFalha}\n\nOpções: /api/ia-falha?modo=erro | formato | normal\n`);
    }
    let arquivo = path.join(DIST, path.normalize(caminho));
    if (!arquivo.startsWith(DIST)) { res.writeHead(403); return res.end(); }
    // Rotas do app (ex.: /resultados) não são arquivos: devolve o index.html.
    const ehArquivo = existsSync(arquivo) && statSync(arquivo).isFile();
    if (!ehArquivo) {
      if (path.extname(caminho)) { res.writeHead(404); return res.end('não encontrado'); }
      arquivo = path.join(DIST, 'index.html');
    }
    const ext = path.extname(arquivo);
    res.writeHead(200, {
      'Content-Type': TIPOS[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    });
    createReadStream(arquivo).pipe(res);
  })
  .listen(PORTA, HOST, () => console.log(`Carona Campus em http://${HOST}:${PORTA}`));
