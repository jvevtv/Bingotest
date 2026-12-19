'use strict';
// Bingo-server zonder afhankelijkheden. Start met:  node server.js
// Vereist Node.js 18 of nieuwer. Zet index.html in dezelfde map.
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const TOKEN = process.env.HOST_TOKEN || crypto.randomBytes(4).toString('hex');
const PAGE = fs.readFileSync(path.join(__dirname, 'index.html'));
const ID_RE = /^[a-z0-9]{8,32}$/;

const LINES = [];
for (let i = 0; i < 5; i++) { LINES.push([0,1,2,3,4].map(c => i*5+c)); LINES.push([0,1,2,3,4].map(r => r*5+i)); }
LINES.push([0,6,12,18,24], [4,8,12,16,20]);
const hasLine = (card, set) => LINES.some(l => l.every(i => card[i] === 0 || set.has(card[i])));
const needed = (card, set) => Math.min(...LINES.map(l => l.filter(i => card[i] !== 0 && !set.has(card[i])).length));
const pick = a => a.splice(crypto.randomInt(a.length), 1)[0];
function newCard() {
  const card = new Array(25).fill(0);
  for (let c = 0; c < 5; c++) {
    const pool = Array.from({length: 15}, (_, i) => c*15+i+1);
    for (let r = 0; r < 5; r++) card[r*5+c] = pick(pool);
  }
  card[12] = 0;
  return card;
}

const players = new Map(), clients = new Set();
let round = 1, drawn = [], last = 0, auto = 0, timer = null;

function draw() {
  const rem = []; for (let i = 1; i <= 75; i++) if (!drawn.includes(i)) rem.push(i);
  if (!rem.length) return false;
  last = rem[crypto.randomInt(rem.length)];   // altijd willekeurig, niemand kan dit sturen
  drawn.push(last);
  return true;
}
function setAuto(s) {
  clearInterval(timer); timer = null; auto = s;
  if (s > 0) timer = setInterval(() => { if (!draw()) setAuto(0); broadcast(); }, s * 1000);
}
function viewFor(c) {
  const p = players.get(c.id), ds = new Set(drawn);
  return {
    round, drawn, last, auto, isHost: c.host,
    me: p ? {name: p.name, card: p.card, marks: [...p.marks], claimed: p.claimed} : null,
    players: [...players.values()].map(q => ({name: q.name, claimed: q.claimed, need: needed(q.card, ds)}))
  };
}
function broadcast() {
  for (const c of clients) c.res.write('data: ' + JSON.stringify(viewFor(c)) + '\n\n');
}
setInterval(() => { for (const c of clients) c.res.write(': ping\n\n'); }, 20000);

const json = (res, code, obj) => { res.writeHead(code, {'content-type': 'application/json'}); res.end(JSON.stringify(obj)); };
const readBody = req => new Promise((ok, no) => {
  let s = ''; req.on('data', d => { s += d; if (s.length > 10000) { no(new Error('Te groot')); req.destroy(); } });
  req.on('end', () => { try { ok(s ? JSON.parse(s) : {}); } catch (e) { no(new Error('Ongeldige data')); } });
});

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, {'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store'});
      return res.end(PAGE);
    }
    if (req.method === 'GET' && url.pathname === '/api/events') {
      const id = url.searchParams.get('id') || '';
      if (!ID_RE.test(id)) { res.writeHead(400); return res.end(); }
      res.writeHead(200, {'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'connection': 'keep-alive', 'x-accel-buffering': 'no'});
      res.write('retry: 2000\n\n');
      const c = {res, id, host: url.searchParams.get('token') === TOKEN};
      clients.add(c);
      res.write('data: ' + JSON.stringify(viewFor(c)) + '\n\n');
      req.on('close', () => clients.delete(c));
      return;
    }
    if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
      const b = await readBody(req), act = url.pathname.slice(5), id = String(b.id || '');
      const isHost = b.token === TOKEN;
      const needHost = () => { if (!isHost) throw new Error('Alleen de host kan dit'); };
      const me = () => { const p = players.get(id); if (!p) throw new Error('Niet aangemeld'); return p; };
      switch (act) {
        case 'join': {
          if (!ID_RE.test(id)) throw new Error('Ongeldige id');
          const name = String(b.name || '').trim().slice(0, 24);
          if (!name) throw new Error('Vul een naam in');
          const p = players.get(id);
          if (p) p.name = name;
          else { if (players.size >= 300) throw new Error('Het spel zit vol'); players.set(id, {name, card: newCard(), marks: new Set(), claimed: 0}); }
          break;
        }
        case 'mark': {
          const p = me(), n = Number(b.n);
          if (!p.card.includes(n)) throw new Error('Dat getal staat niet op je kaart');
          if (!drawn.includes(n)) throw new Error('Dat getal is nog niet getrokken');
          if (p.marks.has(n)) p.marks.delete(n); else p.marks.add(n);
          if (p.claimed && !hasLine(p.card, p.marks)) p.claimed = 0;
          break;
        }
        case 'claim': {
          const p = me();
          if (b.on === false) { p.claimed = 0; break; }
          if (!hasLine(p.card, p.marks)) throw new Error('Je hebt nog geen volle rij, kolom of diagonaal gemarkeerd');
          p.claimed = p.claimed || Date.now();
          break;
        }
        case 'draw': needHost(); if (!draw()) throw new Error('Alle getallen zijn getrokken'); break;
        case 'auto': {
          needHost(); const s = Number(b.s);
          if (![0, 10, 20, 30].includes(s)) throw new Error('Ongeldige waarde');
          setAuto(s); break;
        }
        case 'new': {
          needHost(); round++; drawn = []; last = 0; setAuto(0);
          for (const p of players.values()) { p.card = newCard(); p.marks.clear(); p.claimed = 0; }
          break;
        }
        default: return json(res, 404, {error: 'Onbekend'});
      }
      broadcast();
      return json(res, 200, {ok: true});
    }
    res.writeHead(404); res.end();
  } catch (e) { json(res, 400, {error: e.message}); }
}).listen(PORT, () => {
  const ips = Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
  const base = ips.length ? ips : ['localhost'];
  console.log('\nBingo draait.\n');
  console.log('Spelers openen:   ' + base.map(a => 'http://' + a + ':' + PORT + '/').join('   '));
  console.log('Host opent (geheim): ' + base.map(a => 'http://' + a + ':' + PORT + '/?host=' + TOKEN).join('   ') + '\n');
});
