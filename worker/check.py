"""Smoke test for the local API (wrangler dev on :8787). Run: python3 worker/check.py
Reads ADMIN_PASSWORD from worker/.dev.vars; never prints it."""
import json, pathlib, urllib.request, urllib.error

A = 'http://127.0.0.1:8787'
PW = dict(l.split('=', 1) for l in (pathlib.Path(__file__).parent / '.dev.vars').read_text().split() if '=' in l)['ADMIN_PASSWORD']

def call(path, body=None, auth=False, method=None, origin=None):
    h = {'Content-Type': 'application/json'}
    if auth: h['Authorization'] = 'Bearer ' + PW
    if origin: h['Origin'] = origin
    req = urllib.request.Request(A + path, data=None if body is None else json.dumps(body).encode(), headers=h, method=method)
    try:
        with urllib.request.urlopen(req) as r: return r.status, (json.loads(r.read() or b'null')), dict(r.headers)
    except urllib.error.HTTPError as e: return e.code, json.loads(e.read() or b'null'), dict(e.headers)

order = {'qty': 2, 'buyer': {'name': '테스트', 'tel': '010-0000-0000', 'mail': 't@example.com'},
         'ship': {'name': '테스트', 'tel': '010-0000-0000', 'zip': '13529', 'addr1': '경기 성남시 분당구 판교역로 166', 'addr2': '1층', 'memo': '문 앞', 'gate': '자유 출입'},
         'delivery': '빠른 배송'}
s, o, _ = call('/orders', order); assert s == 200 and o['amount'] == 39900 * 2 + 3000, (s, o)
s, r, _ = call('/confirm', {'paymentKey': 'x', 'orderId': o['id'], 'amount': 100}); assert r['error'] == 'amount_mismatch', r
s, r, _ = call('/confirm', {'paymentKey': 'tgen_fake', 'orderId': o['id'], 'amount': o['amount']})
assert s == 400 and r['error'].startswith('toss_') and 'UNAUTHORIZED' not in r['error'], r   # Toss reached, key accepted
s, r, _ = call('/admin/orders'); assert s == 401, s
s, r, _ = call('/admin/orders', auth=True); assert s == 200 and any(x['id'] == o['id'] for x in r), s
s, r, _ = call('/admin/orders/' + o['id'], {'status': 'bogus'}, auth=True); assert r['error'] == 'bad_status', r
s, r, _ = call('/admin/orders/' + o['id'], {'note': '메모'}, auth=True); assert r == {'ok': True}, r
s, r, _ = call('/admin/orders/' + o['id'], {'status': 'paid'}, auth=True); assert r == {'ok': True}, r
s, r, _ = call('/confirm', {'paymentKey': 'guess', 'orderId': o['id'], 'amount': o['amount']}); assert s == 409, (s, r)  # no order details without its payment
s, r, _ = call('/orders', {'qty': 50}); assert r['error'] == 'bad_qty', r
s, r, h = call('/orders', method='OPTIONS', origin='http://localhost:8766'); assert h.get('Access-Control-Allow-Origin') == 'http://localhost:8766', h
s, r, h = call('/orders', method='OPTIONS', origin='https://evil.example'); assert 'Access-Control-Allow-Origin' not in h, h
print('all checks passed')
