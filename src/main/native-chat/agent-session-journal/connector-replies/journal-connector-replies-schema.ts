/**
 * The reply outbox (design item 125): one row per admitted connector delivery, written with its
 * admission, filled with its outcome at turn end or at boot, and deleted once the cloud accepted it.
 * Created without a user_version change, like the stored output column: released builds name their
 * tables and never read it.
 */
export const JOURNAL_CONNECTOR_REPLIES_SCHEMA = `
CREATE TABLE IF NOT EXISTS journal_connector_replies (
  account TEXT NOT NULL,
  delivery_id TEXT NOT NULL,
  source TEXT NOT NULL,
  external_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  epoch TEXT NOT NULL,
  message_id TEXT NOT NULL,
  queued INTEGER NOT NULL,
  outcome TEXT,
  answer_delivery_id TEXT,
  turn_item_id TEXT,
  prose TEXT,
  failure_json TEXT,
  links_json TEXT,
  filled_at INTEGER,
  sent_at INTEGER,
  took_ms INTEGER,
  turn_started_at INTEGER,
  cut_turn_id TEXT,
  cut_kind TEXT,
  claim_message_id TEXT,
  quiet_rule TEXT,
  tools_ran INTEGER,
  empty_retried INTEGER,
  PRIMARY KEY(account, delivery_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS journal_connector_replies_open
  ON journal_connector_replies(session_id, outcome, sent_at);
`

// Columns later builds added the same way, with no user_version change: an older build never reads
// them. turn_started_at: the answering turn's turn-started `at`, which its reply names. cut_turn_id / cut_kind: the cut that owes the row; claim_message_id: the continuation that
// claimed it. quiet_rule: the quiet-marker rule the row was admitted under. tools_ran: a turn done
// without an answer ran a tool call that may have changed something. empty_retried: its empty turn
// was retried once.
const ADDED_COLUMNS = [
  ['took_ms', 'INTEGER'],
  ['turn_started_at', 'INTEGER'],
  ['cut_turn_id', 'TEXT'],
  ['cut_kind', 'TEXT'],
  ['claim_message_id', 'TEXT'],
  ['quiet_rule', 'TEXT'],
  ['tools_ran', 'INTEGER'],
  ['empty_retried', 'INTEGER']
] as const

/** Creates the table, and adds the columns a table an earlier build made lacks. */
export function ensureJournalConnectorRepliesSchema(db: {
  exec(sql: string): unknown
  prepare(sql: string): { get(...params: unknown[]): unknown }
}): void {
  db.exec(JOURNAL_CONNECTOR_REPLIES_SCHEMA)
  for (const [name, type] of ADDED_COLUMNS) {
    const present = db
      .prepare(`SELECT 1 FROM pragma_table_info('journal_connector_replies') WHERE name=?`)
      .get(name)
    if (!present) {
      db.exec(`ALTER TABLE journal_connector_replies ADD COLUMN ${name} ${type}`)
    }
  }
  // A Stop finds the rows of the messages it took back; an older build ignores these indexes.
  db.exec(`CREATE INDEX IF NOT EXISTS journal_connector_replies_message
    ON journal_connector_replies(session_id, epoch, message_id) WHERE outcome IS NULL;
  CREATE INDEX IF NOT EXISTS journal_connector_replies_claim
    ON journal_connector_replies(claim_message_id) WHERE claim_message_id IS NOT NULL`)
  // An open row naming an answer delivery joined that delivery's turn (a message a person's Stop
  // took back while it waited behind the turn): every write that fills the head fills it alike, so
  // both go in one reply. An older build only fills heads, which this still follows.
  db.exec(`CREATE INDEX IF NOT EXISTS journal_connector_replies_joined
    ON journal_connector_replies(answer_delivery_id) WHERE outcome IS NULL;
  CREATE TRIGGER IF NOT EXISTS journal_connector_replies_joined_fill
  AFTER UPDATE OF outcome ON journal_connector_replies
  WHEN OLD.outcome IS NULL AND NEW.outcome IS NOT NULL
  BEGIN
    UPDATE journal_connector_replies SET outcome=NEW.outcome,
      answer_delivery_id=NEW.answer_delivery_id,turn_item_id=NEW.turn_item_id,prose=NEW.prose,
      failure_json=NEW.failure_json,links_json=NEW.links_json,took_ms=NEW.took_ms,
      turn_started_at=NEW.turn_started_at,tools_ran=NEW.tools_ran,filled_at=NEW.filled_at
    WHERE account=NEW.account AND answer_delivery_id=NEW.delivery_id AND outcome IS NULL
      AND delivery_id<>NEW.delivery_id;
  END`)
}
