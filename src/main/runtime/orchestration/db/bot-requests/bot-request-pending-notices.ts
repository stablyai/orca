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

/** Claims the request's one pending notice; false when it already had one. Call inside the write
 *  that sends the notice, so a claim is never kept without it. */
export function claimBotRequestPendingNotice(
  db: Pick<OrchestrationDb, 'db'>,
  messageId: string,
  why: BotRequestPendingNoticeWhy
): boolean {
  return (
    db.db
      .prepare('INSERT OR IGNORE INTO bot_request_pending_notices (message_id, why) VALUES (?, ?)')
      .run(messageId, why).changes > 0
  )
}
