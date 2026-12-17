CREATE TABLE IF NOT EXISTS orders (
  id          TEXT PRIMARY KEY,
  created_at  INTEGER NOT NULL,
  status      TEXT NOT NULL,          -- pending | paid | ordered | shipping | delivered | canceled
  qty         INTEGER NOT NULL,
  amount      INTEGER NOT NULL,       -- computed on the server, never trusted from the browser
  info        TEXT NOT NULL,          -- JSON: buyer, ship, delivery
  payment     TEXT,                   -- JSON: Toss confirm result (method, approvedAt, receipt...)
  note        TEXT DEFAULT ''         -- seller's own memo
);
CREATE INDEX IF NOT EXISTS orders_created ON orders(created_at);
