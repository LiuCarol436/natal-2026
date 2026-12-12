'use strict';
// Natal 2026: convite público + painel da organizadora. Sem dependências.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = +process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || '/data';
const DB_FILE = path.join(DATA_DIR, 'convidados.json');
const SENHA = process.env.ADMIN_PASSWORD || '';
const PUB = path.join(__dirname, 'public');
if (SENHA.length < 8) { console.error('ADMIN_PASSWORD precisa ter 8+ caracteres'); process.exit(1); }

// ---------- dados ----------
fs.mkdirSync(DATA_DIR, { recursive: true });
let rows = [];
try { rows = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
let saving = Promise.resolve();
function save() {
  const snap = JSON.stringify(rows, null, 1);
  saving = saving.then(async () => {
    const tmp = DB_FILE + '.tmp';
    await fs.promises.writeFile(tmp, snap);
    await fs.promises.rename(tmp, DB_FILE);
    // cópia diária de segurança
    const bk = path.join(DATA_DIR, 'backup-' + new Date().toISOString().slice(0, 10) + '.json');
    await fs.promises.writeFile(bk, snap);
  }).catch(e => console.error('erro ao salvar', e));
  return saving;
}
const now = () => new Date().toISOString();
const newId = () => crypto.randomBytes(8).toString('hex');
const norm = t => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
const STATUS = ['pendente', 'sim', 'talvez', 'nao'];
const str = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, max);
function clean(b, admin) {
  const o = {};
  if ('nome' in b) o.nome = str(b.nome, 80);
  if ('status' in b) o.status = STATUS.includes(b.status) && (admin || b.status !== 'pendente') ? b.status : null;
  if ('pessoas' in b) o.pessoas = Math.max(0, Math.min(50, parseInt(b.pessoas) || 0));
  if ('obs' in b) o.obs = str(b.obs, 500);
  if ('pratos' in b) o.pratos = (Array.isArray(b.pratos) ? b.pratos : []).map(prato).filter(x => x.nome).slice(0, 10);
  return o;
}
const TIPOS = ['salgado', 'doce', 'bebida', 'outro'];
// prato = { nome, tipo }; aceita texto simples, com "(doce)"/"(salgado)" no fim
function prato(x) {
  if (x && typeof x === 'object') return { nome: str(x.nome, 60), tipo: TIPOS.includes(x.tipo) ? x.tipo : '' };
  let nome = str(x, 80), tipo = '';
  const m = nome.match(/\s*\((salgado|doce|bebida|outro)\)\s*$/i);
  if (m) { tipo = m[1].toLowerCase(); nome = nome.slice(0, m.index).trim(); }
  return { nome: nome.slice(0, 60), tipo };
}
const pratosDe = r => (r.pratos || []).map(prato).filter(x => x.nome);
const publico = r => ({ id: r.id, nome: r.nome, status: r.status, pessoas: r.pessoas, pratos: pratosDe(r), obs: r.obs || '' });
const admin = r => { const { token, ...rest } = r; return { ...rest, pratos: pratosDe(r) }; };
const tokOk = (r, t) => r && r.token && typeof t === 'string' && t.length === r.token.length && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(r.token));

// ---------- sessões e limites ----------
const sessoes = new Map(); // token -> expira
const SESS_MS = 30 * 24 * 3600e3;
function cookie(req, nome) {
  const m = (req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(nome + '='));
  return m ? decodeURIComponent(m.slice(nome.length + 1)) : '';
}
function logado(req) {
  const t = cookie(req, 'sessao'); const exp = sessoes.get(t);
  if (!exp) return false;
  if (exp < Date.now()) { sessoes.delete(t); return false; }
  return true;
}
const seguro = req => req.headers['x-forwarded-proto'] === 'https' ? ' Secure;' : '';
const hits = new Map();
function limite(req, chave, max, janelaMs) {
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const k = chave + ':' + ip, t = Date.now();
  const arr = (hits.get(k) || []).filter(x => t - x < janelaMs);
  arr.push(t); hits.set(k, arr);
  return arr.length > max;
}
setInterval(() => { const t = Date.now(); for (const [k, v] of hits) if (!v.some(x => t - x < 3600e3)) hits.delete(k); }, 600e3).unref();

// ---------- http ----------
const SEC = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'",
};
function send(res, code, body, type = 'application/json; charset=utf-8', extra = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  res.writeHead(code, { 'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': 'no-store', ...SEC, ...extra });
  res.end(buf);
}
const json = (res, code, obj, extra) => send(res, code, obj, undefined, extra);
function body(req) {
  return new Promise((ok, fail) => {
    let s = '';
    req.on('data', c => { s += c; if (s.length > 20000) { fail(new Error('grande')); req.destroy(); } });
    req.on('end', () => { try { ok(s ? JSON.parse(s) : {}); } catch (e) { fail(e); } });
    req.on('error', fail);
  });
}
const FILES = { '/': ['convite.html', 'text/html; charset=utf-8'], '/painel': ['painel.html', 'text/html; charset=utf-8'], '/convite.jpg': ['convite.jpg', 'image/jpeg'], '/convite2.jpg': ['convite2.jpg', 'image/jpeg'], '/og.jpg': ['og.jpg', 'image/jpeg'] };
const cache = {};
function arquivo(res, nome, type) {
  const buf = cache[nome] || (cache[nome] = fs.readFileSync(path.join(PUB, nome)));
  const extra = type.startsWith('image') ? { 'Cache-Control': 'public, max-age=86400' } : {};
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': 'no-store', ...SEC, ...extra });
  res.end(buf);
}

async function rota(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname.replace(/\/+$/, '') || '/';
  const m = req.method;

  if (m === 'GET' && FILES[p]) return arquivo(res, ...FILES[p]);
  if (m === 'GET' && p === '/saude') return json(res, 200, { ok: true });

  // ----- público -----
  if (m === 'GET' && p === '/api/pratos') {
    const pratos = rows.filter(r => r.status === 'sim' || r.status === 'talvez').flatMap(pratosDe);
    return json(res, 200, { pratos });
  }
  if (m === 'POST' && p === '/api/respostas') {
    if (limite(req, 'resp', 20, 3600e3)) return json(res, 429, { erro: 'Muitas tentativas. Tente mais tarde.' });
    const d = clean(await body(req), false);
    if (!d.nome || !d.status) return json(res, 400, { erro: 'Preencha o nome e se você vem.' });
    if (d.status === 'nao') d.pessoas = 0; else d.pessoas = Math.max(1, d.pessoas || 1);
    const t = now(), token = crypto.randomBytes(18).toString('hex');
    // liga a um convidado da lista que ainda não respondeu e tem o mesmo nome
    let r = rows.find(x => x.status === 'pendente' && !x.token && norm(x.nome) === norm(d.nome));
    if (r) { const { nome, ...resto } = d; Object.assign(r, resto, { token, respondidoEm: t, atualizadoEm: t, origem: 'convite' }); }
    else { r = { id: newId(), ...d, pratos: d.pratos || [], obs: d.obs || '', token, respondidoEm: t, criadoEm: t, atualizadoEm: t, origem: 'convite' }; rows.push(r); }
    await save();
    return json(res, 201, { ...publico(r), token });
  }
  let mm = p.match(/^\/api\/respostas\/([a-f0-9]{16})$/);
  if (mm) {
    const r = rows.find(x => x.id === mm[1]);
    if (!tokOk(r, req.headers['x-token'])) return json(res, 404, { erro: 'Resposta não encontrada.' });
    if (m === 'GET') return json(res, 200, publico(r));
    if (m === 'PUT') {
      if (limite(req, 'edit', 40, 3600e3)) return json(res, 429, { erro: 'Muitas tentativas. Tente mais tarde.' });
      const d = clean(await body(req), false);
      if ('status' in d && !d.status) return json(res, 400, { erro: 'Resposta inválida.' });
      if ('nome' in d && !d.nome) delete d.nome;
      Object.assign(r, d);
      if (r.status === 'nao') r.pessoas = 0; else r.pessoas = Math.max(1, r.pessoas || 1);
      r.atualizadoEm = r.respondidoEm = now();
      await save();
      return json(res, 200, publico(r));
    }
  }

  // ----- login -----
  if (m === 'POST' && p === '/api/login') {
    if (limite(req, 'login', 8, 900e3)) return json(res, 429, { erro: 'Muitas tentativas. Espere 15 minutos.' });
    const { senha } = await body(req);
    const a = crypto.createHash('sha256').update(String(senha || '')).digest(), b = crypto.createHash('sha256').update(SENHA).digest();
    if (!crypto.timingSafeEqual(a, b)) return json(res, 401, { erro: 'Senha incorreta.' });
    const t = crypto.randomBytes(24).toString('hex'); sessoes.set(t, Date.now() + SESS_MS);
    return json(res, 200, { ok: true }, { 'Set-Cookie': `sessao=${t}; Path=/; HttpOnly;${seguro(req)} SameSite=Strict; Max-Age=${SESS_MS / 1000}` });
  }
  if (m === 'POST' && p === '/api/logout') {
    sessoes.delete(cookie(req, 'sessao'));
    return json(res, 200, { ok: true }, { 'Set-Cookie': `sessao=; Path=/; HttpOnly;${seguro(req)} SameSite=Strict; Max-Age=0` });
  }

  // ----- painel (precisa login) -----
  if (p.startsWith('/api/admin/')) {
    if (!logado(req)) return json(res, 401, { erro: 'Faça login.' });
    if (m === 'GET' && p === '/api/admin/convidados') return json(res, 200, { convidados: rows.map(admin) });
    if (m === 'POST' && p === '/api/admin/convidados') {
      const d = clean(await body(req), true); if (!d.nome) return json(res, 400, { erro: 'Nome obrigatório.' });
      const t = now();
      const r = { id: newId(), status: 'pendente', pessoas: 0, pratos: [], obs: '', ...d, status: d.status || 'pendente', respondidoEm: d.status && d.status !== 'pendente' ? t : '', criadoEm: t, atualizadoEm: t, origem: 'painel' };
      rows.push(r); await save(); return json(res, 201, admin(r));
    }
    if (m === 'POST' && p === '/api/admin/lista') {
      const { nomes } = await body(req);
      const have = new Set(rows.map(r => norm(r.nome))); const t = now(); let n = 0;
      for (const x of (Array.isArray(nomes) ? nomes : []).slice(0, 300)) {
        const nome = str(x, 80); if (!nome || have.has(norm(nome))) continue;
        have.add(norm(nome)); rows.push({ id: newId(), nome, status: 'pendente', pessoas: 0, pratos: [], obs: '', respondidoEm: '', criadoEm: t, atualizadoEm: t, origem: 'painel' }); n++;
      }
      await save(); return json(res, 200, { adicionados: n });
    }
    mm = p.match(/^\/api\/admin\/convidados\/([a-f0-9]{16})$/);
    if (mm) {
      const i = rows.findIndex(x => x.id === mm[1]); if (i < 0) return json(res, 404, { erro: 'Não encontrado.' });
      if (m === 'DELETE') { rows.splice(i, 1); await save(); return json(res, 200, { ok: true }); }
      if (m === 'PUT') {
        const r = rows[i], d = clean(await body(req), true);
        if ('status' in d && !d.status) delete d.status; if ('nome' in d && !d.nome) delete d.nome;
        const mudou = d.status && d.status !== r.status;
        Object.assign(r, d); r.atualizadoEm = now();
        if (r.status === 'pendente') r.respondidoEm = ''; else if (mudou || !r.respondidoEm) r.respondidoEm = r.atualizadoEm;
        await save(); return json(res, 200, admin(r));
      }
    }
  }
  return json(res, 404, { erro: 'Não encontrado.' });
}

http.createServer((req, res) => {
  rota(req, res).catch(e => { console.error(e); if (!res.headersSent) json(res, 400, { erro: 'Pedido inválido.' }); });
}).listen(PORT, () => console.log('Natal 2026 na porta ' + PORT + ', ' + rows.length + ' registros'));
