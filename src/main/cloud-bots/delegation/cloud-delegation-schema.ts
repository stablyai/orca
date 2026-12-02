// The cloud half of a delegation's local record. Its Task hold and state live in remote_placements and
// remote_dispatches with peer_kind 'cloud'; this table keeps what only a cloud row has. New table only,
// so an older build opens the file and ignores it. Created with the orchestration tables (create-tables.ts).
import type Database from '../../sqlite/sync-database'

export const CLOUD_DELEGATION_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS cloud_delegations (
  dispatch_id          TEXT PRIMARY KEY,
  attempt_id           TEXT NOT NULL UNIQUE,
  run_id               TEXT NOT NULL,
  task_id              TEXT NOT NULL,
  -- The Run's consumer generation at the start: a reset since then receives nothing.
  consumer_generation  INTEGER NOT NULL,
  -- The team (or 'user') the attempt was made under; it is read back only under the same one.
  account              TEXT NOT NULL,
  consumer             TEXT NOT NULL,
  -- The PUT body, replayed as is until Sandbox Control answers.
  request              TEXT NOT NULL,
  state                TEXT NOT NULL CHECK(state IN ('reserving', 'accepted', 'settled')),
  attempt_state        TEXT,
  last_attempt         TEXT,
  consume_owed         INTEGER NOT NULL DEFAULT 0,
  consumed_at          TEXT,
  cancel_owed          INTEGER NOT NULL DEFAULT 0,
  cancel_reason        TEXT,
  retries              INTEGER NOT NULL DEFAULT 0,
  retry_at             INTEGER,
  last_error           TEXT,
  created_at           TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at           TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_cloud_delegations_open
  ON cloud_delegations(state) WHERE state <> 'settled' OR consume_owed = 1 OR cancel_owed = 1;
`

/**
 * Run inside an orchestration reset (orchestration-reset.ts), with the paired-server cancels: every open
 * delegation owes Orca Cloud a cancel, sent by the sync loop's sticky retry, before its rows go.
 */
export const OWE_CLOUD_DELEGATION_CANCELS_SQL = `
  UPDATE cloud_delegations SET cancel_owed = 1, cancel_reason = 'Orchestration was reset.',
    retries = 0, retry_at = NULL, updated_at = datetime('now')
    WHERE state <> 'settled';
`

const ensured = new WeakSet<Database.Database>()

/** createTables creates the table on open; this covers a handle opened before it ran (cheap, idempotent). */
export function ensureCloudDelegationSchema(db: Database.Database): void {
  if (ensured.has(db)) {
    return
  }
  db.exec(CLOUD_DELEGATION_SCHEMA_SQL)
  ensured.add(db)
}
