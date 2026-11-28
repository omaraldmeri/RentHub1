'use strict';
// RentHub — خادم كامل بدون أي مكتبات خارجية (Node 22+)
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { db, DATA, UPLOADS, hashPassword, verifyPassword, DUMMY } = require('./db');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC = path.join(__dirname, 'public');
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const TOKEN_TTL = 30 * 24 * 3600 * 1000;

// ---------- الأسرار ----------
const SECRET = (() => {
  if (process.env.SECRET) return process.env.SECRET;
  const f = path.join(DATA, 'secret.key');
  if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8');
  const s = crypto.randomBytes(48).toString('hex');
  fs.writeFileSync(f, s, { mode: 0o600 });
  return s;
})();

// ---------- ثوابت ----------
const CATEGORIES = [
  ['cars', 'سيارات', 'Cars', '🚗'],
  ['apartments', 'شقق', 'Apartments', '🏢'],
  ['houses', 'بيوت وفلل', 'Houses & Villas', '🏠'],
  ['bikes', 'دراجات', 'Bikes', '🚲'],
  ['equipment', 'معدات صناعية وثقيلة', 'Industrial & Heavy Equipment', '🏗️'],
  ['tools', 'عدد وأدوات', 'Tools', '🔧'],
  ['electronics', 'إلكترونيات وكاميرات', 'Electronics & Cameras', '📷'],
  ['events', 'مستلزمات حفلات وأفراح', 'Events & Parties', '🎉'],
  ['fashion', 'ملابس وفساتين', 'Fashion & Dresses', '👗'],
  ['outdoor', 'رحلات ورياضة', 'Outdoor & Sports', '⛺'],
  ['furniture', 'أثاث', 'Furniture', '🛋️'],
  ['boats', 'قوارب ودراجات مائية', 'Boats & Jet Skis', '🛥️'],
  ['other', 'أخرى', 'Other', '📦'],
];
const CAT_IDS = new Set(CATEGORIES.map((c) => c[0]));
const UNITS = ['hour', 'day', 'week', 'month', 'year'];
const CURRENCIES = ['JOD', 'USD', 'SAR', 'AED', 'EUR', 'EGP', 'KWD', 'QAR'];

const MIME = {
  'image/jpeg': { ext: 'jpg', kind: 'image', max: 10 << 20 },
  'image/png': { ext: 'png', kind: 'image', max: 10 << 20 },
  'image/webp': { ext: 'webp', kind: 'image', max: 10 << 20 },
  'image/gif': { ext: 'gif', kind: 'image', max: 10 << 20 },
  'video/mp4': { ext: 'mp4', kind: 'video', max: 80 << 20 },
  'video/webm': { ext: 'webm', kind: 'video', max: 80 << 20 },
  'video/quicktime': { ext: 'mov', kind: 'video', max: 80 << 20 },
};
const EXT_MIME = Object.fromEntries(Object.entries(MIME).map(([m, v]) => [v.ext, m]));
const STATIC_MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
};

function magicOk(ext, b) {
  const s = (i, n) => b.subarray(i, i + n).toString('latin1');
  switch (ext) {
    case 'jpg': return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    case 'png': return b[0] === 0x89 && s(1, 3) === 'PNG';
    case 'gif': return s(0, 4) === 'GIF8';
    case 'webp': return s(0, 4) === 'RIFF' && s(8, 4) === 'WEBP';
    case 'mp4': case 'mov': return s(4, 4) === 'ftyp';
    case 'webm': return b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3;
    default: return false;
  }
}

// ---------- أدوات ----------
class HttpError extends Error {
  constructor(status, code, message) { super(message || code); this.status = status; this.code = code; }
}
const bad = (message, field) => Object.assign(new HttpError(400, 'validation', message), { field });

function send(res, status, obj, headers = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}

async function readJson(req, limit = 1 << 20) {
  let size = 0; const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new HttpError(413, 'too_large');
    chunks.push(c);
  }
  if (!size) return {};
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw 0;
    return v;
  } catch { throw bad('Invalid JSON body'); }
}

function str(v, min, max, field, { optional = false } = {}) {
  if (v == null || v === '') { if (optional) return null; throw bad(`${field} is required`, field); }
  if (typeof v !== 'string') throw bad(`${field} must be text`, field);
  const s = v.trim().replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
  if (s.length < min || s.length > max) throw bad(`${field} must be ${min}-${max} characters`, field);
  return s;
}
function num(v, min, max, field, { optional = false } = {}) {
  if (v == null || v === '') { if (optional) return null; throw bad(`${field} is required`, field); }
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw bad(`${field} is invalid`, field);
  return n;
}
const PHONE_RE = /^\+?[0-9\s\-()]{7,20}$/;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;

const buckets = new Map();
function rateLimit(key, max, windowMs) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || b.reset < now) { b = { n: 0, reset: now + windowMs }; buckets.set(key, b); }
  if (++b.n > max) throw new HttpError(429, 'rate_limited');
}
setInterval(() => { const n = Date.now(); for (const [k, b] of buckets) if (b.reset < n) buckets.delete(k); }, 60000).unref();
const clientIp = (req) => (TRUST_PROXY && req.headers['x-forwarded-for']?.split(',')[0].trim()) || req.socket.remoteAddress || 'ip';

// ---------- الرموز (Tokens) ----------
const b64 = (b) => Buffer.from(b).toString('base64url');
function signToken(uid) {
  const p = b64(JSON.stringify({ uid, exp: Date.now() + TOKEN_TTL }));
  return `${p}.${crypto.createHmac('sha256', SECRET).update(p).digest('base64url')}`;
}
function verifyToken(tok) {
  if (typeof tok !== 'string') return null;
  const [p, sig] = tok.split('.');
  if (!p || !sig) return null;
  const exp = crypto.createHmac('sha256', SECRET).update(p).digest();
  let got; try { got = Buffer.from(sig, 'base64url'); } catch { return null; }
  if (got.length !== exp.length || !crypto.timingSafeEqual(got, exp)) return null;
  try {
    const d = JSON.parse(Buffer.from(p, 'base64url').toString());
    return d.exp > Date.now() ? d.uid : null;
  } catch { return null; }
}
function authUser(req) {
  const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
  if (!m) return null;
  const uid = verifyToken(m[1]);
  return uid ? db.prepare('SELECT id,name,email,phone,city,bio,created_at FROM users WHERE id=?').get(uid) || null : null;
}

// ---------- SSE للدردشة الفورية ----------
const streams = new Map();
const tickets = new Map();
function pushTo(uid, event, data) {
  const set = streams.get(uid);
  if (!set) return;
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const r of set) r.write(msg);
}
setInterval(() => { for (const set of streams.values()) for (const r of set) r.write(': ping\n\n'); }, 25000).unref();

// ---------- منطق الإعلانات ----------
const publicUser = (u) => ({ id: u.id, name: u.name, email: u.email, phone: u.phone, city: u.city, bio: u.bio, created_at: u.created_at });

function mediaMap(ids) {
  const m = new Map();
  if (!ids.length) return m;
  const rows = db.prepare(`SELECT listing_id,url,type FROM listing_media WHERE listing_id IN (${ids.map(() => '?').join(',')}) ORDER BY listing_id,position,id`).all(...ids);
  for (const r of rows) { if (!m.has(r.listing_id)) m.set(r.listing_id, []); m.get(r.listing_id).push({ url: r.url, type: r.type }); }
  return m;
}
function favSet(uid, ids) {
  if (!uid || !ids.length) return new Set();
  return new Set(db.prepare(`SELECT listing_id FROM favorites WHERE user_id=? AND listing_id IN (${ids.map(() => '?').join(',')})`).all(uid, ...ids).map((r) => r.listing_id));
}
function card(l, media, favs) {
  const ms = media.get(l.id) || [];
  return {
    id: l.id, title: l.title, category: l.category, city: l.city, price: l.price, price_unit: l.price_unit,
    currency: l.currency, status: l.status, views: l.views, created_at: l.created_at,
    cover: ms.find((x) => x.type === 'image')?.url || null,
    has_video: ms.some((x) => x.type === 'video'), media_count: ms.length, is_fav: favs.has(l.id),
  };
}
function cards(rows, uid) {
  const ids = rows.map((r) => r.id);
  const media = mediaMap(ids), favs = favSet(uid, ids);
  return rows.map((r) => card(r, media, favs));
}

function parseListing(b, uid) {
  const category = str(b.category, 1, 30, 'category');
  if (!CAT_IDS.has(category)) throw bad('category is invalid', 'category');
  const price_unit = str(b.price_unit, 1, 10, 'price_unit');
  if (!UNITS.includes(price_unit)) throw bad('price_unit is invalid', 'price_unit');
  const currency = str(b.currency || 'JOD', 3, 3, 'currency').toUpperCase();
  if (!CURRENCIES.includes(currency)) throw bad('currency is invalid', 'currency');
  const phone = str(b.phone, 7, 20, 'phone', { optional: true });
  if (phone && !PHONE_RE.test(phone)) throw bad('phone is invalid', 'phone');
  let attrs = {};
  if (b.attrs != null) {
    if (typeof b.attrs !== 'object' || Array.isArray(b.attrs)) throw bad('attrs is invalid', 'attrs');
    const entries = Object.entries(b.attrs).slice(0, 12);
    for (const [k, v] of entries) {
      if (v == null || v === '') continue;
      attrs[str(k, 1, 30, 'attr key')] = str(String(v), 1, 100, 'attr value');
    }
  }
  const mediaUrls = Array.isArray(b.media) ? b.media : [];
  if (mediaUrls.length > 12) throw bad('Too many media files (max 12)', 'media');
  const media = mediaUrls.map((url, i) => {
    const up = typeof url === 'string' ? db.prepare('SELECT kind FROM uploads WHERE url=? AND user_id=?').get(url, uid) : null;
    if (!up) throw bad('media file not found', 'media');
    return { url, type: up.kind, position: i };
  });
  return {
    title: str(b.title, 3, 120, 'title'), description: str(b.description, 10, 5000, 'description'),
    category, city: str(b.city, 2, 60, 'city'), price: num(b.price, 0, 1e9, 'price'), price_unit, currency,
    deposit: num(b.deposit, 0, 1e9, 'deposit', { optional: true }), phone, attrs: JSON.stringify(attrs), media,
  };
}
function saveMedia(listingId, media) {
  db.prepare('DELETE FROM listing_media WHERE listing_id=?').run(listingId);
  const ins = db.prepare('INSERT INTO listing_media(listing_id,url,type,position) VALUES(?,?,?,?)');
  for (const m of media) ins.run(listingId, m.url, m.type, m.position);
}
function tx(fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

// ---------- المسارات ----------
const routes = [];
function route(method, pattern, opts, handler) {
  if (typeof opts === 'function') { handler = opts; opts = {}; }
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
  routes.push({ method, re, keys, opts, handler });
}
const needUser = { auth: true };

route('GET', '/api/health', () => ({ ok: true }));

route('GET', '/api/meta', () => ({
  categories: CATEGORIES.map(([id, ar, en, icon]) => ({ id, ar, en, icon })), units: UNITS, currencies: CURRENCIES,
}));

// --- الحسابات ---
route('POST', '/api/register', async ({ req }) => {
  rateLimit('reg:' + clientIp(req), 10, 3600e3);
  const b = await readJson(req);
  const name = str(b.name, 2, 60, 'name');
  const email = str(b.email, 5, 320, 'email').toLowerCase();
  if (!EMAIL_RE.test(email)) throw bad('email is invalid', 'email');
  const phone = str(b.phone, 7, 20, 'phone');
  if (!PHONE_RE.test(phone)) throw bad('phone is invalid', 'phone');
  const password = typeof b.password === 'string' ? b.password : '';
  if (password.length < 8 || password.length > 128) throw bad('password must be 8-128 characters', 'password');
  if (db.prepare('SELECT 1 FROM users WHERE email=?').get(email)) throw new HttpError(409, 'email_taken');
  const r = db.prepare('INSERT INTO users(name,email,phone,pass_hash,created_at) VALUES(?,?,?,?,?)').run(name, email, phone, hashPassword(password), Date.now());
  const user = db.prepare('SELECT * FROM users WHERE id=?').get(r.lastInsertRowid);
  return [201, { token: signToken(user.id), user: publicUser(user) }];
});

route('POST', '/api/login', async ({ req }) => {
  rateLimit('login:' + clientIp(req), 20, 15 * 60e3);
  const b = await readJson(req);
  const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
  const password = typeof b.password === 'string' ? b.password.slice(0, 128) : '';
  rateLimit('loginE:' + email, 10, 15 * 60e3);
  const user = db.prepare('SELECT * FROM users WHERE email=?').get(email);
  const ok = verifyPassword(password, user ? user.pass_hash : DUMMY);
  if (!user || !ok) throw new HttpError(401, 'invalid_credentials');
  return { token: signToken(user.id), user: publicUser(user) };
});

route('GET', '/api/me', needUser, ({ user }) => ({ user: publicUser(user) }));

route('PUT', '/api/me', needUser, async ({ req, user }) => {
  const b = await readJson(req);
  const name = str(b.name, 2, 60, 'name');
  const phone = str(b.phone, 7, 20, 'phone');
  if (!PHONE_RE.test(phone)) throw bad('phone is invalid', 'phone');
  const city = str(b.city, 2, 60, 'city', { optional: true });
  const bio = str(b.bio, 1, 500, 'bio', { optional: true });
  if (b.new_password) {
    const full = db.prepare('SELECT pass_hash FROM users WHERE id=?').get(user.id);
    if (!verifyPassword(String(b.current_password || ''), full.pass_hash)) throw new HttpError(401, 'invalid_credentials');
    if (typeof b.new_password !== 'string' || b.new_password.length < 8 || b.new_password.length > 128) throw bad('password must be 8-128 characters', 'new_password');
    db.prepare('UPDATE users SET pass_hash=? WHERE id=?').run(hashPassword(b.new_password), user.id);
  }
  db.prepare('UPDATE users SET name=?,phone=?,city=?,bio=? WHERE id=?').run(name, phone, city, bio, user.id);
  return { user: publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(user.id)) };
});

route('GET', '/api/users/:id', ({ params, user }) => {
  const u = db.prepare('SELECT id,name,city,bio,created_at FROM users WHERE id=?').get(Number(params.id));
  if (!u) throw new HttpError(404, 'not_found');
  const rows = db.prepare("SELECT * FROM listings WHERE user_id=? AND status IN ('available','rented') ORDER BY created_at DESC LIMIT 60").all(u.id);
  return { user: u, listings: cards(rows, user?.id) };
});

// --- الإعلانات ---
route('GET', '/api/listings', ({ query, user }) => {
  const where = ["l.status='available'"]; const args = [];
  if (query.q) {
    const like = '%' + String(query.q).slice(0, 80).replace(/[\\%_]/g, '\\$&') + '%';
    where.push("(l.title LIKE ? ESCAPE '\\' OR l.description LIKE ? ESCAPE '\\')"); args.push(like, like);
  }
  if (query.category && CAT_IDS.has(query.category)) { where.push('l.category=?'); args.push(query.category); }
  if (query.city) { where.push("l.city LIKE ? ESCAPE '\\'"); args.push('%' + String(query.city).slice(0, 60).replace(/[\\%_]/g, '\\$&') + '%'); }
  if (query.unit && UNITS.includes(query.unit)) { where.push('l.price_unit=?'); args.push(query.unit); }
  if (query.min != null && query.min !== '' && Number.isFinite(+query.min)) { where.push('l.price>=?'); args.push(+query.min); }
  if (query.max != null && query.max !== '' && Number.isFinite(+query.max)) { where.push('l.price<=?'); args.push(+query.max); }
  const order = { price_asc: 'l.price ASC, l.id DESC', price_desc: 'l.price DESC, l.id DESC', popular: 'l.views DESC, l.id DESC' }[query.sort] || 'l.created_at DESC, l.id DESC';
  const limit = 12, page = Math.max(1, parseInt(query.page) || 1);
  const w = where.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) c FROM listings l WHERE ${w}`).get(...args).c;
  const rows = db.prepare(`SELECT l.* FROM listings l WHERE ${w} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args, limit, (page - 1) * limit);
  return { items: cards(rows, user?.id), total, page, pages: Math.max(1, Math.ceil(total / limit)) };
});

route('GET', '/api/listings/:id', ({ params, user }) => {
  const id = Number(params.id);
  const l = db.prepare("SELECT * FROM listings WHERE id=? AND status!='deleted'").get(id);
  if (!l) throw new HttpError(404, 'not_found');
  const isOwner = user?.id === l.user_id;
  if (l.status === 'hidden' && !isOwner) throw new HttpError(404, 'not_found');
  if (!isOwner) db.prepare('UPDATE listings SET views=views+1 WHERE id=?').run(id);
  const owner = db.prepare('SELECT id,name,phone,city,created_at FROM users WHERE id=?').get(l.user_id);
  const count = db.prepare("SELECT COUNT(*) c FROM listings WHERE user_id=? AND status IN ('available','rented')").get(l.user_id).c;
  const media = db.prepare('SELECT url,type FROM listing_media WHERE listing_id=? ORDER BY position,id').all(id);
  let attrs = {}; try { attrs = JSON.parse(l.attrs); } catch { /* ignore */ }
  return {
    listing: {
      id: l.id, title: l.title, description: l.description, category: l.category, city: l.city, price: l.price,
      price_unit: l.price_unit, currency: l.currency, deposit: l.deposit, status: l.status, views: l.views + (isOwner ? 0 : 1),
      created_at: l.created_at, attrs, media, is_owner: isOwner,
      is_fav: !!user && !!db.prepare('SELECT 1 FROM favorites WHERE user_id=? AND listing_id=?').get(user.id, id),
      // رقم الهاتف لا يظهر إلا للمستخدمين المسجّلين
      phone: user ? l.phone || owner.phone : null,
      owner: { id: owner.id, name: owner.name, city: owner.city, member_since: owner.created_at, listings_count: count },
    },
  };
});

route('POST', '/api/listings', needUser, async ({ req, user }) => {
  rateLimit('newlist:' + user.id, 20, 3600e3);
  const d = parseListing(await readJson(req), user.id);
  const id = tx(() => {
    const now = Date.now();
    const r = db.prepare(`INSERT INTO listings(user_id,title,description,category,city,price,price_unit,currency,deposit,phone,attrs,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(user.id, d.title, d.description, d.category, d.city, d.price, d.price_unit, d.currency, d.deposit, d.phone, d.attrs, now, now);
    saveMedia(r.lastInsertRowid, d.media);
    return Number(r.lastInsertRowid);
  });
  return [201, { id }];
});

function ownedListing(id, user) {
  const l = db.prepare("SELECT * FROM listings WHERE id=? AND status!='deleted'").get(Number(id));
  if (!l) throw new HttpError(404, 'not_found');
  if (l.user_id !== user.id) throw new HttpError(403, 'forbidden');
  return l;
}

route('PUT', '/api/listings/:id', needUser, async ({ req, params, user }) => {
  const l = ownedListing(params.id, user);
  const b = await readJson(req);
  const d = parseListing(b, user.id);
  const status = b.status == null ? l.status : b.status;
  if (!['available', 'rented', 'hidden'].includes(status)) throw bad('status is invalid', 'status');
  tx(() => {
    db.prepare(`UPDATE listings SET title=?,description=?,category=?,city=?,price=?,price_unit=?,currency=?,deposit=?,phone=?,attrs=?,status=?,updated_at=? WHERE id=?`)
      .run(d.title, d.description, d.category, d.city, d.price, d.price_unit, d.currency, d.deposit, d.phone, d.attrs, status, Date.now(), l.id);
    saveMedia(l.id, d.media);
  });
  return { ok: true };
});

route('PATCH', '/api/listings/:id/status', needUser, async ({ req, params, user }) => {
  const l = ownedListing(params.id, user);
  const { status } = await readJson(req);
  if (!['available', 'rented', 'hidden'].includes(status)) throw bad('status is invalid', 'status');
  db.prepare('UPDATE listings SET status=?,updated_at=? WHERE id=?').run(status, Date.now(), l.id);
  return { ok: true };
});

route('DELETE', '/api/listings/:id', needUser, ({ params, user }) => {
  const l = ownedListing(params.id, user);
  // حذف ناعم: تبقى المحادثات القديمة سليمة
  tx(() => {
    db.prepare("UPDATE listings SET status='deleted',updated_at=? WHERE id=?").run(Date.now(), l.id);
    db.prepare('DELETE FROM listing_media WHERE listing_id=?').run(l.id);
    db.prepare('DELETE FROM favorites WHERE listing_id=?').run(l.id);
  });
  return { ok: true };
});

route('GET', '/api/my/listings', needUser, ({ user }) => {
  const rows = db.prepare("SELECT * FROM listings WHERE user_id=? AND status!='deleted' ORDER BY created_at DESC").all(user.id);
  return { items: cards(rows, user.id) };
});

route('GET', '/api/favorites', needUser, ({ user }) => {
  const rows = db.prepare(`SELECT l.* FROM favorites f JOIN listings l ON l.id=f.listing_id
    WHERE f.user_id=? AND l.status IN ('available','rented') ORDER BY f.created_at DESC`).all(user.id);
  return { items: cards(rows, user.id) };
});

route('POST', '/api/listings/:id/favorite', needUser, ({ params, user }) => {
  const id = Number(params.id);
  if (!db.prepare("SELECT 1 FROM listings WHERE id=? AND status IN ('available','rented')").get(id)) throw new HttpError(404, 'not_found');
  const ex = db.prepare('SELECT 1 FROM favorites WHERE user_id=? AND listing_id=?').get(user.id, id);
  if (ex) db.prepare('DELETE FROM favorites WHERE user_id=? AND listing_id=?').run(user.id, id);
  else db.prepare('INSERT INTO favorites(user_id,listing_id,created_at) VALUES(?,?,?)').run(user.id, id, Date.now());
  return { is_fav: !ex };
});

route('POST', '/api/listings/:id/report', needUser, async ({ req, params, user }) => {
  rateLimit('report:' + user.id, 10, 3600e3);
  const id = Number(params.id);
  if (!db.prepare("SELECT 1 FROM listings WHERE id=? AND status!='deleted'").get(id)) throw new HttpError(404, 'not_found');
  const b = await readJson(req);
  db.prepare('INSERT INTO reports(listing_id,user_id,reason,created_at) VALUES(?,?,?,?)').run(id, user.id, str(b.reason, 3, 500, 'reason'), Date.now());
  return [201, { ok: true }];
});

// --- رفع الملفات (صور / فيديو) ---
route('POST', '/api/upload', { auth: true, raw: true }, async ({ req, user }) => {
  rateLimit('upload:' + user.id, 60, 3600e3);
  const ctype = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const info = MIME[ctype];
  if (!info) { req.resume(); throw new HttpError(415, 'bad_file'); }
  if ((Number(req.headers['content-length']) || 0) > info.max) { req.resume(); throw new HttpError(413, 'file_too_large'); }
  const name = crypto.randomBytes(16).toString('hex') + '.' + info.ext;
  const file = path.join(UPLOADS, name);
  let size = 0, head = Buffer.alloc(0), tooBig = false;
  const out = fs.createWriteStream(file);
  try {
    await new Promise((resolve, reject) => {
      req.on('data', (c) => {
        size += c.length;
        if (head.length < 16) head = Buffer.concat([head, c]).subarray(0, 16);
        if (size > info.max && !tooBig) { tooBig = true; req.unpipe(out); out.destroy(); req.resume(); reject(new HttpError(413, 'file_too_large')); }
      });
      out.on('finish', resolve);
      out.on('error', reject);
      req.on('error', reject);
      req.on('aborted', () => reject(new HttpError(400, 'aborted')));
      req.pipe(out);
    });
    if (!size || !magicOk(info.ext, head)) throw new HttpError(415, 'bad_file');
  } catch (e) {
    fs.unlink(file, () => {});
    throw e;
  }
  const url = '/uploads/' + name;
  db.prepare('INSERT INTO uploads(user_id,url,kind,size,created_at) VALUES(?,?,?,?,?)').run(user.id, url, info.kind, size, Date.now());
  return [201, { url, type: info.kind }];
});

// --- الدردشة ---
function conv(id, user) {
  const c = db.prepare('SELECT * FROM conversations WHERE id=?').get(Number(id));
  if (!c || (c.renter_id !== user.id && c.owner_id !== user.id)) throw new HttpError(404, 'not_found');
  return c;
}
const otherOf = (c, uid) => (c.renter_id === uid ? c.owner_id : c.renter_id);

route('POST', '/api/conversations', needUser, async ({ req, user }) => {
  const b = await readJson(req);
  const l = db.prepare("SELECT id,user_id FROM listings WHERE id=? AND status IN ('available','rented')").get(Number(b.listing_id));
  if (!l) throw new HttpError(404, 'not_found');
  if (l.user_id === user.id) throw new HttpError(403, 'own_listing');
  db.prepare('INSERT OR IGNORE INTO conversations(listing_id,renter_id,owner_id,created_at) VALUES(?,?,?,?)').run(l.id, user.id, l.user_id, Date.now());
  const c = db.prepare('SELECT id FROM conversations WHERE listing_id=? AND renter_id=?').get(l.id, user.id);
  return { id: c.id };
});

route('GET', '/api/conversations', needUser, ({ user }) => {
  const rows = db.prepare(`
    SELECT c.id, c.listing_id, l.title,
      (SELECT url FROM listing_media m WHERE m.listing_id=l.id AND m.type='image' ORDER BY position LIMIT 1) cover,
      u.id other_id, u.name other_name,
      (SELECT body FROM messages WHERE conversation_id=c.id ORDER BY id DESC LIMIT 1) last_body,
      (SELECT media_type FROM messages WHERE conversation_id=c.id ORDER BY id DESC LIMIT 1) last_media,
      COALESCE((SELECT created_at FROM messages WHERE conversation_id=c.id ORDER BY id DESC LIMIT 1), c.created_at) last_at,
      (SELECT COUNT(*) FROM messages WHERE conversation_id=c.id AND sender_id!=? AND read_at IS NULL) unread
    FROM conversations c
    JOIN listings l ON l.id=c.listing_id
    JOIN users u ON u.id = CASE WHEN c.renter_id=? THEN c.owner_id ELSE c.renter_id END
    WHERE c.renter_id=? OR c.owner_id=?
    ORDER BY last_at DESC`).all(user.id, user.id, user.id, user.id);
  return { items: rows };
});

route('GET', '/api/unread', needUser, ({ user }) => ({
  count: db.prepare(`SELECT COUNT(*) c FROM messages m JOIN conversations c ON c.id=m.conversation_id
    WHERE (c.renter_id=? OR c.owner_id=?) AND m.sender_id!=? AND m.read_at IS NULL`).get(user.id, user.id, user.id).c,
}));

route('GET', '/api/conversations/:id/messages', needUser, ({ params, query, user }) => {
  const c = conv(params.id, user);
  const after = Number(query.after) || 0;
  const l = db.prepare('SELECT id,title,status FROM listings WHERE id=?').get(c.listing_id);
  const other = db.prepare('SELECT id,name FROM users WHERE id=?').get(otherOf(c, user.id));
  const items = db.prepare('SELECT id,sender_id,body,media_url,media_type,created_at,read_at FROM messages WHERE conversation_id=? AND id>? ORDER BY id LIMIT 300').all(c.id, after);
  const r = db.prepare('UPDATE messages SET read_at=? WHERE conversation_id=? AND sender_id!=? AND read_at IS NULL').run(Date.now(), c.id, user.id);
  if (r.changes) pushTo(other.id, 'read', { conversation_id: c.id });
  return { conversation: { id: c.id, listing: l, other }, items };
});

route('POST', '/api/conversations/:id/messages', needUser, async ({ req, params, user }) => {
  rateLimit('msg:' + user.id, 60, 60e3);
  const c = conv(params.id, user);
  const b = await readJson(req);
  const body = str(b.body, 0, 2000, 'body', { optional: true }) || '';
  let media_url = null, media_type = null;
  if (b.media_url) {
    const up = db.prepare('SELECT kind FROM uploads WHERE url=? AND user_id=?').get(String(b.media_url), user.id);
    if (!up) throw bad('media file not found', 'media_url');
    media_url = String(b.media_url); media_type = up.kind;
  }
  if (!body && !media_url) throw bad('message is empty', 'body');
  const now = Date.now();
  const r = db.prepare('INSERT INTO messages(conversation_id,sender_id,body,media_url,media_type,created_at) VALUES(?,?,?,?,?,?)').run(c.id, user.id, body, media_url, media_type, now);
  const message = { id: Number(r.lastInsertRowid), sender_id: user.id, body, media_url, media_type, created_at: now, read_at: null };
  const listing = db.prepare('SELECT title FROM listings WHERE id=?').get(c.listing_id);
  const payload = { conversation_id: c.id, message, from_name: user.name, listing_title: listing.title };
  pushTo(otherOf(c, user.id), 'chat', payload);
  pushTo(user.id, 'chat', payload); // مزامنة الأجهزة الأخرى
  return [201, { message }];
});

route('POST', '/api/stream-ticket', needUser, ({ user }) => {
  const t = crypto.randomBytes(24).toString('hex');
  tickets.set(t, { uid: user.id, exp: Date.now() + 60e3 });
  for (const [k, v] of tickets) if (v.exp < Date.now()) tickets.delete(k);
  return { ticket: t };
});

route('GET', '/api/stream', { raw: true }, ({ req, res, query }) => {
  const t = tickets.get(query.ticket);
  tickets.delete(query.ticket);
  if (!t || t.exp < Date.now()) throw new HttpError(401, 'unauthorized');
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write('retry: 3000\n\n');
  if (!streams.has(t.uid)) streams.set(t.uid, new Set());
  streams.get(t.uid).add(res);
  req.on('close', () => { const s = streams.get(t.uid); if (s) { s.delete(res); if (!s.size) streams.delete(t.uid); } });
  return undefined;
});

// ---------- الملفات الثابتة ----------
function sendFile(req, res, file, type, extra = {}) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    const h = { 'Content-Type': type, 'Accept-Ranges': 'bytes', ...extra };
    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      let start, end;
      if (m && (m[1] || m[2])) {
        if (m[1] === '') { start = Math.max(0, st.size - Number(m[2])); end = st.size - 1; }
        else { start = Number(m[1]); end = m[2] === '' ? st.size - 1 : Math.min(Number(m[2]), st.size - 1); }
      }
      if (start === undefined || start > end || start >= st.size) {
        res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end();
      }
      res.writeHead(206, { ...h, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { ...h, 'Content-Length': st.size });
    fs.createReadStream(file).pipe(res);
  });
}

function serveStatic(req, res, pathname) {
  if (pathname.startsWith('/uploads/')) {
    const name = pathname.slice(9);
    const m = /^[a-f0-9]{32}\.(jpg|png|webp|gif|mp4|webm|mov)$/.exec(name);
    if (!m) { res.writeHead(404); return res.end(); }
    return sendFile(req, res, path.join(UPLOADS, name), EXT_MIME[m[1]], {
      'Cache-Control': 'public, max-age=31536000, immutable', 'Content-Security-Policy': "default-src 'none'; sandbox",
    });
  }
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { res.writeHead(400); return res.end(); }
  let file = path.normalize(path.join(PUBLIC, rel));
  if (file !== PUBLIC && !file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  if (rel.endsWith('/')) file = path.join(file, 'index.html');
  const ext = path.extname(file).toLowerCase();
  if (!ext) file = path.join(PUBLIC, 'index.html'); // SPA fallback
  const type = STATIC_MIME[path.extname(file).toLowerCase()];
  if (!type) { res.writeHead(404); return res.end(); }
  sendFile(req, res, file, type, { 'Cache-Control': file.endsWith('sw.js') || file.endsWith('.html') ? 'no-cache' : 'public, max-age=300' });
}

const CSP = "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Content-Security-Policy', CSP);
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch { res.writeHead(400); return res.end(); }
  const pathname = url.pathname;

  if (!pathname.startsWith('/api/')) {
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    return serveStatic(req, res, pathname);
  }

  try {
    const r = routes.find((x) => x.method === req.method && x.re.test(pathname));
    if (!r) {
      if (routes.some((x) => x.re.test(pathname))) throw new HttpError(405, 'method_not_allowed');
      throw new HttpError(404, 'not_found');
    }
    const m = r.re.exec(pathname);
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    const user = authUser(req);
    if (r.opts.auth && !user) { if (r.opts.raw) req.resume(); throw new HttpError(401, 'unauthorized'); }
    const out = await r.handler({ req, res, params, query: Object.fromEntries(url.searchParams), user });
    if (res.headersSent || out === undefined) return;
    if (Array.isArray(out)) send(res, out[0], out[1]); else send(res, 200, out);
  } catch (e) {
    if (res.headersSent) return res.end();
    if (e instanceof HttpError) {
      return send(res, e.status, { error: e.code, message: e.message, field: e.field }, e.status === 429 ? { 'Retry-After': '60' } : {});
    }
    console.error(e);
    send(res, 500, { error: 'server_error', message: 'Internal server error' });
  }
});

// تنظيف الملفات اليتيمة (مرفوعة ولم تُستخدم خلال 24 ساعة)
function cleanupOrphans() {
  const rows = db.prepare(`SELECT id,url FROM uploads WHERE created_at<? AND url NOT IN (SELECT url FROM listing_media)
    AND url NOT IN (SELECT media_url FROM messages WHERE media_url IS NOT NULL)`).all(Date.now() - 24 * 3600e3);
  for (const r of rows) {
    fs.unlink(path.join(UPLOADS, path.basename(r.url)), () => {});
    db.prepare('DELETE FROM uploads WHERE id=?').run(r.id);
  }
}
setInterval(cleanupOrphans, 3600e3).unref();

server.requestTimeout = 10 * 60e3;
server.listen(PORT, () => console.log(`RentHub is running → http://localhost:${PORT}`));
