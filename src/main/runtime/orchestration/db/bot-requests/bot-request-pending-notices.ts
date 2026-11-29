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
  why         TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS bot_request_pending_start (
  id              INTEGER PRIMARY KEY CHECK(id = 1),
  after_sequence  INTEGER NOT NULL
);
INSERT OR IGNORE INTO bot_request_pending_start (id, after_sequence)
  SELECT 1, COALESCE(MAX(sequence), 0) FROM messages;
`

/** Whether mail `m` may have a pending word: sent after the last mail this database held when it
 *  first had pending words (written once, with its table). Requests sent before are never told or
 *  saved one; every request since stays in view until it ends, however long Orca was down or
 *  asleep. A message sequence, so no request sent in the same second as the upgrade crosses it.
 *  The sweep, the claim and a saved word all test it here. */
export const PENDING_WORD_SCOPE_SQL =
  'm.sequence > (SELECT after_sequence FROM bot_request_pending_start)'

/** Mail `m` its chat's lane still owes: never offered, or offered under a send it still holds. A
 *  pointer handover leaves the mail unread with no send, and its agent may already have it. */
export const LANE_OWED_SQL = `(m.delivered_at IS NULL
    OR EXISTS (SELECT 1 FROM structured_mail_sends s WHERE s.message_id = m.id))`

export type BotRequestPendingNoticeWhy = 'not-started' | 'untaken'

/** A word decided for a request but not given yet, because its sender couldn't be verified: saved
 *  (JSON) so the untaken sweep gives it as decided, such as a Retry card's. A later decision, which
 *  knows more (a card the send was since kept as), replaces it. */
export function owePendingNotice(
  db: Pick<OrchestrationDb, 'db'>,
  messageId: string,
  why: string
): void {
  db.db
    .prepare(
      `INSERT INTO bot_request_pending_owed (message_id, why)
         SELECT m.id, ?2 FROM messages m WHERE m.id = ?1 AND ${PENDING_WORD_SCOPE_SQL}
       ON CONFLICT(message_id) DO UPDATE SET why = excluded.why`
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

/** Drops saved words no longer owed: told, ended, read, gone, or no longer owed by the chat's lane,
 *  by the same test the sweep and the claim use. */
export function pruneOwedPendingNotices(db: Pick<OrchestrationDb, 'db'>): void {
  db.db.exec(`DELETE FROM bot_request_pending_owed AS w
    WHERE EXISTS (SELECT 1 FROM bot_request_pending_notices p WHERE p.message_id = w.message_id)
       OR EXISTS (SELECT 1 FROM bot_request_outcomes o WHERE o.message_id = w.message_id)
       OR NOT EXISTS (SELECT 1 FROM messages m WHERE m.id = w.message_id AND m.read = 0
                        AND ${LANE_OWED_SQL})`)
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
         WHERE EXISTS (SELECT 1 FROM messages m WHERE m.id = ?1 AND m.read = 0
                         AND ${PENDING_WORD_SCOPE_SQL} AND ${LANE_OWED_SQL})
           AND NOT EXISTS (SELECT 1 FROM bot_request_outcomes o WHERE o.message_id = ?1)`
      )
      .run(messageId, why).changes > 0
  if (claimed) {
    db.db.prepare('DELETE FROM bot_request_pending_owed WHERE message_id = ?').run(messageId)
  }
  return claimed
}
