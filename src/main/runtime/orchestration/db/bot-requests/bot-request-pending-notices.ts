// The one notice a bot request's sender may get while the request is still open: its chat's agent
// did not start. Never an outcome; the request still ends as it would have.
import type { OrchestrationDb } from '../orchestration-db'

export const BOT_REQUEST_PENDING_NOTICE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS bot_request_pending_notices (
  message_id  TEXT PRIMARY KEY,
  noticed_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
`

/** Claims the notice only while the unread request is untaken and this attempt still holds it. */
export function claimBotRequestPendingNotice(
  db: Pick<OrchestrationDb, 'db'>,
  messageId: string,
  attempt: { sessionId: string; operationId: string }
): boolean {
  return (
    db.db
      .prepare(
        `INSERT OR IGNORE INTO bot_request_pending_notices (message_id)
         SELECT ?1
         WHERE EXISTS (SELECT 1 FROM messages m WHERE m.id = ?1 AND m.read = 0)
           AND EXISTS (SELECT 1 FROM bot_requests r WHERE r.message_id = ?1 AND r.taken_by IS NULL)
           AND NOT EXISTS (SELECT 1 FROM bot_request_outcomes o WHERE o.message_id = ?1)
           AND EXISTS (SELECT 1 FROM structured_mail_sends s
             WHERE s.message_id = ?1 AND s.session_id = ?2 AND s.operation_id = ?3)
           AND NOT EXISTS (SELECT 1 FROM structured_mail_sends s
             WHERE s.message_id = ?1 AND (s.session_id <> ?2 OR s.operation_id <> ?3))`
      )
      .run(messageId, attempt.sessionId, attempt.operationId).changes > 0
  )
}
