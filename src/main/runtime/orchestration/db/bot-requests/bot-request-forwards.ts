// Links self-chat forwards to the original bot request(s) whose custody they carry.
// Ordering invariant: forward admission and release of the main chat's hold happen in one
// transaction (`admitBotRequest` / `admitReservedBotRequest` `onAdmitted`), with no await in
// between; marking originals and prior forwards read keeps a late retirement from re-stamping them.
import type { OrchestrationDb, OrchestrationDbConnection } from '../orchestration-db'
import type { BotRequestOutcome } from './bot-request-outcomes'

export const BOT_REQUEST_FORWARD_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS bot_request_forwards (
  forward_message_id  TEXT NOT NULL,
  original_message_id TEXT NOT NULL,
  PRIMARY KEY (forward_message_id, original_message_id)
);
CREATE INDEX IF NOT EXISTS idx_bot_request_forwards_original
  ON bot_request_forwards(original_message_id);
`

const pluckIds = (rows: Record<string, unknown>[]): string[] =>
  rows.flatMap(({ id }) => (typeof id === 'string' ? [id] : []))

/** Atomically links `forwardMessageId` to each still-open original, marks originals and prior
 *  forwards read, and releases `taken_by`/`awaiting`. Must run inside the forward's admission tx. */
export function recordBotRequestForwards(
  db: OrchestrationDb,
  forwardMessageId: string,
  originalMessageIds: readonly string[]
): void {
  if (originalMessageIds.length === 0) {
    return
  }
  const settled = db.db.prepare('SELECT 1 FROM bot_request_outcomes WHERE message_id = ? LIMIT 1')
  const link = db.db.prepare(
    'INSERT OR IGNORE INTO bot_request_forwards (forward_message_id, original_message_id) VALUES (?, ?)'
  )
  const markRead = db.db.prepare('UPDATE messages SET read = 1 WHERE id = ? AND read = 0')
  const markPrior = db.db.prepare(
    `UPDATE messages SET read = 1 WHERE read = 0 AND id IN (
       SELECT forward_message_id FROM bot_request_forwards WHERE original_message_id = ? AND forward_message_id <> ?)`
  )
  const release = db.db.prepare(
    'UPDATE bot_requests SET taken_by = NULL, awaiting = NULL WHERE message_id = ?'
  )
  for (const originalId of originalMessageIds) {
    if (settled.get(originalId) !== undefined) {
      continue
    }
    link.run(forwardMessageId, originalId)
    markRead.run(originalId)
    markPrior.run(originalId, forwardMessageId)
    release.run(originalId)
  }
}

/** Original request IDs carried by `forwardMessageIds` (flattened to root at admission). */
export function forwardedOriginalsOf(
  db: OrchestrationDbConnection,
  forwardMessageIds: readonly string[],
  opts: { onlyOpen?: boolean; onlyUnreadForwards?: boolean } = {}
): string[] {
  if (forwardMessageIds.length === 0) {
    return []
  }
  const marks = forwardMessageIds.map(() => '?').join(',')
  const unreadJoin = opts.onlyUnreadForwards
    ? 'JOIN messages fm ON fm.id = f.forward_message_id'
    : ''
  const unreadWhere = opts.onlyUnreadForwards ? ' AND fm.read = 0' : ''
  const openJoin = opts.onlyOpen
    ? 'LEFT JOIN bot_request_outcomes o ON o.message_id = f.original_message_id'
    : ''
  const openWhere = opts.onlyOpen ? ' AND o.message_id IS NULL' : ''
  return pluckIds(
    db.db
      .prepare(
        `SELECT DISTINCT f.original_message_id AS id
         FROM bot_request_forwards f ${unreadJoin} ${openJoin}
         LEFT JOIN messages m ON m.id = f.original_message_id
         WHERE f.forward_message_id IN (${marks})${unreadWhere}${openWhere}
         ORDER BY COALESCE(m.sequence, 0) ASC, f.original_message_id ASC`
      )
      .all(...forwardMessageIds)
  )
}

export function isBotRequestForward(db: OrchestrationDbConnection, messageId: string): boolean {
  return (
    db.db
      .prepare('SELECT 1 FROM bot_request_forwards WHERE forward_message_id = ? LIMIT 1')
      .get(messageId) !== undefined
  )
}

export function hasOpenForwardForOriginal(
  db: OrchestrationDbConnection,
  originalMessageId: string,
  excludeForwardId?: string
): boolean {
  const exclude = excludeForwardId ? ' AND f.forward_message_id <> ?' : ''
  const sql = `SELECT 1 FROM bot_request_forwards f
    LEFT JOIN bot_request_outcomes o ON o.message_id = f.forward_message_id
    WHERE f.original_message_id = ?${exclude} AND o.message_id IS NULL LIMIT 1`
  const row = excludeForwardId
    ? db.db.prepare(sql).get(originalMessageId, excludeForwardId)
    : db.db.prepare(sql).get(originalMessageId)
  return row !== undefined
}

export function findUnreadForwardInMailboxes(
  db: OrchestrationDbConnection,
  originalMessageId: string,
  mailboxes: ReadonlySet<string>
): string | null {
  if (mailboxes.size === 0) {
    return null
  }
  const handles = [...mailboxes]
  const row = db.db
    .prepare(
      `SELECT m.id FROM bot_request_forwards f
       JOIN messages m ON m.id = f.forward_message_id
       LEFT JOIN bot_request_outcomes o ON o.message_id = f.forward_message_id
       WHERE f.original_message_id = ? AND m.read = 0 AND o.message_id IS NULL
         AND m.to_handle IN (${handles.map(() => '?').join(',')})
       LIMIT 1`
    )
    .get(originalMessageId, ...handles)
  return typeof row?.id === 'string' ? row.id : null
}

/** Passively settles open forwards whose carried originals have all ended, without waking main chat. */
export function settleClosedForwardsOfOriginal(
  db: OrchestrationDbConnection,
  originalMessageId: string,
  outcome: BotRequestOutcome
): void {
  const openForwards = pluckIds(
    db.db
      .prepare(
        `SELECT f.forward_message_id AS id FROM bot_request_forwards f
         LEFT JOIN bot_request_outcomes o ON o.message_id = f.forward_message_id
         WHERE f.original_message_id = ? AND o.message_id IS NULL`
      )
      .all(originalMessageId)
  )
  for (const forwardId of openForwards) {
    if (forwardedOriginalsOf(db, [forwardId], { onlyOpen: true }).length === 0) {
      db.db
        .prepare('INSERT OR IGNORE INTO bot_request_outcomes (message_id, outcome) VALUES (?, ?)')
        .run(forwardId, outcome)
      db.db
        .prepare('UPDATE bot_requests SET awaiting = NULL WHERE message_id = ? AND awaiting = 1')
        .run(forwardId)
    }
  }
}
