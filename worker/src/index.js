// Order + payment API for the 72H KIT shop.
// POST /orders                 create a pending order; amount is computed here, not in the browser
// POST /confirm                confirm a Toss payment against the stored amount, mark the order paid
// GET  /admin/orders           list orders                 (Authorization: Bearer <ADMIN_PASSWORD>)
// POST /admin/orders/:id       update status / note        (same auth)

const PRICE = 39900, SHIP = 3000, MAX_QTY = 9;
const STATUSES = ['pending', 'paid', 'ordered', 'shipping', 'delivered', 'canceled'];

export default {
  async fetch(req, env) {
    const cors = corsHeaders(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const url = new URL(req.url);
    let res;
    try {
      if (req.method === 'POST' && url.pathname === '/orders') res = await createOrder(req, env);
      else if (req.method === 'POST' && url.pathname === '/confirm') res = await confirm(req, env);
      else if (url.pathname.startsWith('/admin/')) res = await admin(req, env, url);
      else res = json({ error: 'not_found' }, 404);
    } catch (e) {
      res = json({ error: 'server_error', message: String(e.message || e) }, 500);
    }
    for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
    return res;
  },
};

function corsHeaders(req, env) {
  const origin = req.headers.get('Origin') || '';
  const ok = (env.ALLOWED_ORIGINS || '').split(',').includes(origin);
  return ok ? {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,Authorization',
    'Vary': 'Origin',
  } : {};
}

const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);

async function createOrder(req, env) {
  const b = await req.json().catch(() => ({}));
  const qty = Number(b.qty);
  if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QTY) return json({ error: 'bad_qty' }, 400);
  const info = {
    buyer: { name: str(b.buyer?.name, 40), tel: str(b.buyer?.tel, 20), mail: str(b.buyer?.mail, 100) },
    ship: {
      name: str(b.ship?.name, 40), tel: str(b.ship?.tel, 20), zip: str(b.ship?.zip, 10),
      addr1: str(b.ship?.addr1), addr2: str(b.ship?.addr2, 100), memo: str(b.ship?.memo, 100), gate: str(b.ship?.gate, 100),
    },
    delivery: str(b.delivery, 100),
  };
  const missing = [info.buyer.name, info.buyer.tel, info.buyer.mail, info.ship.name, info.ship.tel, info.ship.zip, info.ship.addr1, info.ship.addr2].some(v => !v);
  if (missing) return json({ error: 'missing_fields' }, 400);
  const amount = PRICE * qty + SHIP;
  const now = Date.now();
  const id = 'KIT' + new Date(now + 9 * 3600e3).toISOString().slice(2, 10).replace(/-/g, '') + '-' + crypto.randomUUID().slice(0, 8);
  await env.DB.prepare('INSERT INTO orders (id, created_at, status, qty, amount, info) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, now, 'pending', qty, amount, JSON.stringify(info)).run();
  return json({ id, amount, orderName: '1인 3일분 비상식량 키트 × ' + qty });
}

async function confirm(req, env) {
  const b = await req.json().catch(() => ({}));
  const paymentKey = str(b.paymentKey, 200), orderId = str(b.orderId, 60), amount = Number(b.amount);
  const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first();
  if (!order) return json({ error: 'order_not_found' }, 404);
  if (order.status !== 'pending') { // already confirmed (e.g. page reload): answer again only to the same payment
    const done = order.payment ? JSON.parse(order.payment) : {};
    return done.paymentKey && done.paymentKey === paymentKey ? json(publicOrder(order)) : json({ error: 'already_processed' }, 409);
  }
  if (amount !== order.amount) return json({ error: 'amount_mismatch' }, 400);

  const r = await fetch('https://api.tosspayments.com/v1/payments/confirm', {
    method: 'POST',
    headers: { Authorization: 'Basic ' + btoa(env.TOSS_SECRET_KEY + ':'), 'Content-Type': 'application/json' },
    body: JSON.stringify({ paymentKey, orderId, amount }),
  });
  const p = await r.json().catch(() => ({}));
  if (!r.ok) return json({ error: 'toss_' + (p.code || r.status), message: p.message || '' }, 400);

  const payment = {
    paymentKey: p.paymentKey, method: p.method, easyPay: p.easyPay?.provider || null,
    approvedAt: p.approvedAt, totalAmount: p.totalAmount, receiptUrl: p.receipt?.url || null,
    card: p.card ? { issuer: p.card.issuerCode, number: p.card.number, installment: p.card.installmentPlanMonths } : null,
    test: String(env.TOSS_SECRET_KEY).startsWith('test_'),
  };
  await env.DB.prepare("UPDATE orders SET status = 'paid', payment = ? WHERE id = ? AND status = 'pending'")
    .bind(JSON.stringify(payment), orderId).run();
  return json(publicOrder({ ...order, status: 'paid', payment: JSON.stringify(payment) }));
}

const publicOrder = o => ({ id: o.id, status: o.status, qty: o.qty, amount: o.amount, info: JSON.parse(o.info), payment: o.payment ? JSON.parse(o.payment) : null });

async function admin(req, env, url) {
  if (!env.ADMIN_PASSWORD || !(await sameText(req.headers.get('Authorization') || '', 'Bearer ' + env.ADMIN_PASSWORD)))
    return json({ error: 'unauthorized' }, 401);
  if (req.method === 'GET' && url.pathname === '/admin/orders') {
    const { results } = await env.DB.prepare('SELECT * FROM orders ORDER BY created_at DESC LIMIT 500').all();
    return json(results.map(o => ({ ...publicOrder(o), created_at: o.created_at, note: o.note })));
  }
  const m = url.pathname.match(/^\/admin\/orders\/([\w-]+)$/);
  if (req.method === 'POST' && m) {
    const b = await req.json().catch(() => ({}));
    if (b.status !== undefined && !STATUSES.includes(b.status)) return json({ error: 'bad_status' }, 400);
    const r = await env.DB.prepare('UPDATE orders SET status = COALESCE(?, status), note = COALESCE(?, note) WHERE id = ?')
      .bind(b.status ?? null, b.note === undefined ? null : str(b.note, 500), m[1]).run();
    return r.meta.changes ? json({ ok: true }) : json({ error: 'order_not_found' }, 404);
  }
  return json({ error: 'not_found' }, 404);
}

// constant-time compare via SHA-256 digests
async function sameText(a, b) {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([a, b].map(s => crypto.subtle.digest('SHA-256', enc.encode(s))));
  const u = new Uint8Array(x), v = new Uint8Array(y);
  let d = 0; for (let i = 0; i < u.length; i++) d |= u[i] ^ v[i];
  return d === 0;
}
