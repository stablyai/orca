import Database from '../../../sqlite/sync-database'

/**
 * The shared journal exactly as v1.4.220 to v1.4.223 created it: `git show v1.4.223:` of
 * journal-database-schema.ts (`createJournalTablesSql`, `createAgentSessionRecordTablesSql`,
 * user_version 4) and queued-message-schema.ts (`ensureQueuedMessagesTable`), copied verbatim.
 */
const V1_4_223_JOURNAL_SQL = `
CREATE TABLE IF NOT EXISTS journal_rows (
  session_id TEXT    NOT NULL,
  epoch      TEXT    NOT NULL,
  seq        INTEGER NOT NULL,
  ts         INTEGER NOT NULL,
  row_json   TEXT    NOT NULL,
  PRIMARY KEY (session_id, epoch, seq)
);
CREATE TABLE IF NOT EXISTS journal_sessions (
  session_id   TEXT PRIMARY KEY,
  workspace_id TEXT    NOT NULL,
  epoch        TEXT    NOT NULL
);
CREATE TABLE IF NOT EXISTS journal_repairs (
  session_id   TEXT PRIMARY KEY,
  epoch        TEXT    NOT NULL,
  content_from INTEGER NOT NULL,
  repaired_at  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS journal_imports (
  session_id TEXT PRIMARY KEY,
  epoch      TEXT    NOT NULL,
  tip        INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS journal_set_aside (
  session_id TEXT PRIMARY KEY,
  epoch      TEXT    NOT NULL,
  tip        INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_session_records (
  session_id  TEXT PRIMARY KEY,
  record_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_session_operations (
  operation_key TEXT PRIMARY KEY,
  row_json      TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_session_retired_claim_keys (
  key_id     TEXT PRIMARY KEY,
  retired_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_session_tabs (
  tab_id     TEXT PRIMARY KEY,
  session_id TEXT    NOT NULL,
  position   INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_session_store_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS queued_messages (
  session_id      TEXT    NOT NULL,
  message_id      TEXT    NOT NULL,
  position        INTEGER NOT NULL,
  body_json       TEXT    NOT NULL,
  fingerprint     TEXT    NOT NULL,
  created_at      INTEGER NOT NULL,
  host_instance   TEXT    NOT NULL,
  state           TEXT    NOT NULL,
  hold_reason     TEXT,
  returned_reason TEXT,
  returned_rejection TEXT,
  settled_at      INTEGER,
  settled_by_op   TEXT,
  consumed_as     TEXT,
  carried_from    TEXT,
  queued_epoch    TEXT,
  queued_sequence INTEGER,
  PRIMARY KEY (session_id, message_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS queued_messages_consumed_as
  ON queued_messages (session_id, consumed_as) WHERE consumed_as IS NOT NULL;
`

/** The tables v1.4.223's writable open leaves in a new journal, or in one v1.4.219 created. */
export function v1_4_223Journal(filename: string): void {
  const db = new Database(filename)
  try {
    db.pragma('journal_mode = WAL')
    db.exec(V1_4_223_JOURNAL_SQL)
    db.pragma('user_version = 4')
  } finally {
    db.close()
  }
}
