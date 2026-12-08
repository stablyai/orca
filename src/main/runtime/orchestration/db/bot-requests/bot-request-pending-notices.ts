// The one notice a bot request's sender may get while the request is still open: its chat's agent
// did not start. Never an outcome; the request still ends as it would have.
import type { OrchestrationDb } from '../orchestration-db'

export const BOT_REQUEST_PENDING_NOTICE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS bot_request_pending_notices (
  message_id  TEXT PRIMARY KEY,
  noticed_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
`

/** Claims the notice only while the unread request (or its unread forward `attemptMessageId`) is
 *  untaken and this attempt still holds it. */
export function claimBotRequestPendingNotice(
  db: Pick<OrchestrationDb, 'db'>,
  messageId: string,
  attempt: { sessionId: string; operationId: string },
  attemptMessageId = messageId
): boolean {
  return (
    db.db
      .prepare(
        `INSERT OR IGNORE INTO bot_request_pending_notices (message_id)
         SELECT r.message_id FROM bot_requests r
         JOIN messages m ON m.id = ?4
         JOIN structured_mail_sends s ON s.mailbox_handle = m.to_handle AND s.message_id = m.id
         WHERE r.message_id = ?1 AND m.read = 0 AND r.taken_by IS NULL
           AND s.session_id = ?2 AND s.operation_id = ?3
           AND NOT EXISTS (SELECT 1 FROM bot_request_outcomes o WHERE o.message_id = r.message_id)`
      )
      .run(messageId, attempt.sessionId, attempt.operationId, attemptMessageId).changes > 0
  )
}
