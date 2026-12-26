/** Worker join tables on the coordinator. Link secrets and tunnel credentials are stored as
 *  SHA-256 hashes only; joinable_pools rows are written by the pool store. */
export const WORKER_JOIN_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS worker_join_links (
  id            TEXT PRIMARY KEY,
  kind          TEXT NOT NULL CHECK(kind IN ('host', 'pool')),
  pool          TEXT,
  label         TEXT,
  trust         TEXT NOT NULL CHECK(trust IN ('owner', 'restricted', 'none')),
  secret_hash   TEXT NOT NULL,
  uses          INTEGER NOT NULL DEFAULT 0,
  max_uses      INTEGER,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_at    TEXT,
  revoked_at    TEXT
);
CREATE TABLE IF NOT EXISTS joined_workers (
  environment_id   TEXT PRIMARY KEY,
  tunnel_id        TEXT NOT NULL UNIQUE,
  name             TEXT NOT NULL,
  installation_id  TEXT NOT NULL,
  machine_key      TEXT NOT NULL,
  pool             TEXT,
  link_id          TEXT NOT NULL,
  credential_hash  TEXT NOT NULL,
  state            TEXT NOT NULL CHECK(state IN ('joined', 'retired')),
  joined_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  retired_at       TEXT
);
CREATE INDEX IF NOT EXISTS idx_joined_workers_pool ON joined_workers(pool, state);
CREATE INDEX IF NOT EXISTS idx_joined_workers_installation ON joined_workers(installation_id);
CREATE TABLE IF NOT EXISTS coordinator_worker_image (
  id          INTEGER PRIMARY KEY CHECK(id = 1),
  image       TEXT NOT NULL,
  version     TEXT,
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE IF NOT EXISTS coordinator_worker_chart (
  id          INTEGER PRIMARY KEY CHECK(id = 1),
  ref         TEXT NOT NULL,
  version     TEXT NOT NULL,
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE IF NOT EXISTS joinable_pools (
  name        TEXT PRIMARY KEY,
  config      TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
`
