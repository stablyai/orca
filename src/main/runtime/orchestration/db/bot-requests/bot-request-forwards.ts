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

const FORWARDS_CTE = `
  WITH RECURSIVE forwards(id) AS (
    SELECT forward_message_id FROM bot_request_forwards WHERE original_message_id = ?
    UNION
    SELECT f.forward_message_id FROM bot_request_forwards f JOIN forwards p ON f.original_message_id = p.id
  )`

const ORIGINALS_TAIL = `
  UNION
  SELECT f.original_message_id FROM bot_request_forwards f JOIN chain c ON f.forward_message_id = c.id`

function readSafe<T>(fallback: T, read: () => T): T {
  try {
    return read()
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes('no such table') &&
      error.message.includes('bot_request_forwards')
    ) {
      return fallback
    }
    throw error
  }
}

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

/** Root original request IDs transitively carried by `forwardMessageIds` (optionally only open or unread forwards). */
export function forwardedOriginalsOf(
  db: OrchestrationDbConnection,
  forwardMessageIds: readonly string[],
  opts: { onlyOpen?: boolean; onlyUnreadForwards?: boolean } = {}
): string[] {
  if (forwardMessageIds.length === 0) {
    return []
  }
  const marks = forwardMessageIds.map(() => '?').join(',')
  const seed = opts.onlyUnreadForwards
    ? `SELECT f.original_message_id FROM bot_request_forwards f JOIN messages m ON m.id = f.forward_message_id WHERE m.id IN (${marks}) AND m.read = 0`
    : `SELECT original_message_id FROM bot_request_forwards WHERE forward_message_id IN (${marks})`
  const openJoin = opts.onlyOpen ? 'LEFT JOIN bot_request_outcomes o ON o.message_id = c.id' : ''
  const openWhere = opts.onlyOpen ? 'o.message_id IS NULL AND ' : ''
  return readSafe([], () =>
    pluckIds(
      db.db
        .prepare(
          `WITH RECURSIVE chain(id) AS (${seed}${ORIGINALS_TAIL})
           SELECT DISTINCT c.id FROM chain c ${openJoin} LEFT JOIN messages m ON m.id = c.id
           WHERE ${openWhere}NOT EXISTS (SELECT 1 FROM bot_request_forwards f2 WHERE f2.forward_message_id = c.id)
           ORDER BY COALESCE(m.sequence, 0) ASC, c.id ASC`
        )
        .all(...forwardMessageIds)
    )
  )
}

export function isBotRequestForward(db: OrchestrationDbConnection, messageId: string): boolean {
  return readSafe(
    false,
    () =>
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
  return readSafe(false, () => {
    const exclude = excludeForwardId ? ' AND f.forward_message_id <> ?' : ''
    const sql = `SELECT 1 FROM bot_request_forwards f
      LEFT JOIN bot_request_outcomes o ON o.message_id = f.forward_message_id
      WHERE f.original_message_id = ?${exclude} AND o.message_id IS NULL LIMIT 1`
    const row = excludeForwardId
      ? db.db.prepare(sql).get(originalMessageId, excludeForwardId)
      : db.db.prepare(sql).get(originalMessageId)
    return row !== undefined
  })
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
  return readSafe(null, () => {
    const row = db.db
      .prepare(
        `${FORWARDS_CTE}
         SELECT m.id FROM forwards f JOIN messages m ON m.id = f.id
         LEFT JOIN bot_request_outcomes o ON o.message_id = f.id
         WHERE m.read = 0 AND o.message_id IS NULL AND m.to_handle IN (${handles.map(() => '?').join(',')})
         LIMIT 1`
      )
      .get(originalMessageId, ...handles)
    return typeof row?.id === 'string' ? row.id : null
  })
}

/** Passively settles open forwards whose carried originals have all ended, without waking main chat. */
export function settleClosedForwardsOfOriginal(
  db: OrchestrationDbConnection,
  originalMessageId: string,
  outcome: BotRequestOutcome
): void {
  const openForwards = readSafe<string[]>([], () =>
    pluckIds(
      db.db
        .prepare(
          `${FORWARDS_CTE}
           SELECT f.id FROM forwards f LEFT JOIN bot_request_outcomes o ON o.message_id = f.id
           WHERE o.message_id IS NULL`
        )
        .all(originalMessageId)
    )
  )
  for (const forwardId of openForwards) {
    if (forwardedOriginalsOf(db, [forwardId], { onlyOpen: true }).length === 0) {
      db.db
        .prepare('INSERT OR IGNORE INTO bot_request_outcomes (message_id, outcome) VALUES (?, ?)')
        .run(forwardId, outcome)
      db.db
        .prepare('UPDATE bot_requests SET awaiting = NULL WHERE message_id = ? AND awaiting = 1')
        .run(forwardId)
      if (outcome === 'answered') {
        db.db.prepare('UPDATE messages SET read = 1 WHERE id = ? AND read = 0').run(forwardId)
      }
    }
  }
}
