// A reply is evidence for the sender to review, never proof the requested result arrived.
// next_at names the reminder first (if any), then the deadline. One row per original message.
export const REPLY_DEADLINE_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS reply_deadlines (
    message_id TEXT PRIMARY KEY,
    accepted_at INTEGER NOT NULL,
    deadline_at INTEGER NOT NULL,
    next_at INTEGER,
    notice_id TEXT,
    resolved_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_reply_deadlines_next
    ON reply_deadlines(next_at) WHERE next_at IS NOT NULL;
  CREATE TRIGGER IF NOT EXISTS reply_deadline_message_deleted AFTER DELETE ON messages
    BEGIN DELETE FROM reply_deadlines WHERE message_id = OLD.id; END;
`

export type PendingReplyDeadline = {
  message_id: string
  accepted_at: number
  deadline_at: number
  next_at: number
  notice_id: string | null
}
