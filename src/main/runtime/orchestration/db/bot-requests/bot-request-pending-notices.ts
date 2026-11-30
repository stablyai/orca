// The one notice a bot request's sender may get while the request is still open: its chat's agent
// did not start. Never an outcome; the request still ends as it would have.
import type { OrchestrationDb } from '../orchestration-db'

export const BOT_REQUEST_PENDING_NOTICE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS bot_request_pending_notices (
  message_id  TEXT PRIMARY KEY,
  noticed_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
`

/** Claims the request's one pending notice; false when it already had one, or when the request is
 *  no longer open: read or ended. Checked inside the write that sends the notice, so a request read
 *  or ended while the caller awaited is never told it waits. */
export function claimBotRequestPendingNotice(
  db: Pick<OrchestrationDb, 'db'>,
  messageId: string
): boolean {
  return (
    db.db
      .prepare(
        `INSERT OR IGNORE INTO bot_request_pending_notices (message_id)
         SELECT ?1
         WHERE EXISTS (SELECT 1 FROM messages m WHERE m.id = ?1 AND m.read = 0)
           AND NOT EXISTS (SELECT 1 FROM bot_request_outcomes o WHERE o.message_id = ?1)`
      )
      .run(messageId).changes > 0
  )
}
