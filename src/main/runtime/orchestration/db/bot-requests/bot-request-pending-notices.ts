// The one notice a bot request's sender may get while the request is still open: its chat could not
// start, or has not taken it. Never an outcome; the request still ends as it would have.
import type { OrchestrationDb } from '../orchestration-db'

export const BOT_REQUEST_PENDING_NOTICE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS bot_request_pending_notices (
  message_id  TEXT PRIMARY KEY,
  why         TEXT NOT NULL CHECK(why IN ('not-started', 'untaken')),
  noticed_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS bot_request_pending_owed (
  message_id  TEXT PRIMARY KEY,
  why         TEXT
);
`

export type BotRequestPendingNoticeWhy = 'not-started' | 'untaken'

/** A request whose word is owed but could not be given yet: its sender or chat couldn't be read, or
 *  its chat was working. The untaken sweep looks at these whatever their age, so a long wait never
 *  drops the word. `why` (JSON) is the word already decided, such as a Retry card's; null when the
 *  sweep words it as untaken. A later why never replaces a decided one. */
export function owePendingNotice(
  db: Pick<OrchestrationDb, 'db'>,
  messageId: string,
  why: string | null = null
): void {
  db.db
    .prepare(
      `INSERT INTO bot_request_pending_owed (message_id, why) VALUES (?, ?)
       ON CONFLICT(message_id) DO UPDATE SET why = COALESCE(why, excluded.why)`
    )
    .run(messageId, why)
}

/** The word decided for an owed request, as saved; undefined when none was. */
export function owedPendingNoticeWhy(
  db: Pick<OrchestrationDb, 'db'>,
  messageId: string
): string | undefined {
  const why = db.db
    .prepare('SELECT why FROM bot_request_pending_owed WHERE message_id = ?')
    .get(messageId)?.why
  return typeof why === 'string' ? why : undefined
}

/** Drops owed words no longer owed: told, read, ended, or gone. */
export function pruneOwedPendingNotices(db: Pick<OrchestrationDb, 'db'>): void {
  db.db.exec(`DELETE FROM bot_request_pending_owed
    WHERE EXISTS (SELECT 1 FROM bot_request_pending_notices p WHERE p.message_id = bot_request_pending_owed.message_id)
       OR EXISTS (SELECT 1 FROM bot_request_outcomes o WHERE o.message_id = bot_request_pending_owed.message_id)
       OR NOT EXISTS (SELECT 1 FROM messages m WHERE m.id = bot_request_pending_owed.message_id AND m.read = 0)`)
}

/** Claims the request's one pending notice; false when it already had one, or when the request
 *  is no longer open: read, ended, or no longer owed by its chat's lane (a pointer handover with no
 *  send left). Rechecked here, inside the write that sends the notice, so a request read or ended
 *  while the caller awaited is never told it waits. */
export function claimBotRequestPendingNotice(
  db: Pick<OrchestrationDb, 'db'>,
  messageId: string,
  why: BotRequestPendingNoticeWhy
): boolean {
  const claimed =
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
  if (claimed) {
    db.db.prepare('DELETE FROM bot_request_pending_owed WHERE message_id = ?').run(messageId)
  }
  return claimed
}
