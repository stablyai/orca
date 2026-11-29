// The one notice a bot request's sender may get while the request is still open: its chat could not
// start, or has not taken it. Never an outcome; the request still ends as it would have.
import type { OrchestrationDb } from '../orchestration-db'

export const BOT_REQUEST_PENDING_NOTICE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS bot_request_pending_notices (
  message_id  TEXT PRIMARY KEY,
  why         TEXT NOT NULL CHECK(why IN ('not-started', 'untaken')),
  noticed_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
`

export type BotRequestPendingNoticeWhy = 'not-started' | 'untaken'

/** Claims the request's one pending notice; false when it already had one, or when the request
 *  is no longer open: read, ended, or no longer owed by its chat's lane (a pointer handover with no
 *  send left). Rechecked here, inside the write that sends the notice, so a request read or ended
 *  while the caller awaited is never told it waits. */
export function claimBotRequestPendingNotice(
  db: Pick<OrchestrationDb, 'db'>,
  messageId: string,
  why: BotRequestPendingNoticeWhy
): boolean {
  return (
    db.db
      .prepare(
        `INSERT OR IGNORE INTO bot_request_pending_notices (message_id, why)
         SELECT ?1, ?2
         WHERE EXISTS (
             SELECT 1 FROM messages m WHERE m.id = ?1 AND m.read = 0
               AND (m.delivered_at IS NULL
                    OR EXISTS (SELECT 1 FROM structured_mail_sends s WHERE s.message_id = m.id)))
           AND NOT EXISTS (SELECT 1 FROM bot_request_outcomes o WHERE o.message_id = ?1)`
      )
      .run(messageId, why).changes > 0
  )
}
