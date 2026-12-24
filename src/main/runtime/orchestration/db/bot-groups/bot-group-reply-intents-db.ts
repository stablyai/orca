import type { OrchestrationDbConnection } from '../orchestration-db'
import { runBotGroupTransaction } from './bot-group-messages-db'

export type BotGroupReplyIntent = {
  sessionId: string
  turnId: string
  groupId: string
  threadId: string | undefined
  after: number
  reply: number
  endedAt: number
}

// Leave headroom for concurrent reservations even when a stored counter is at the Date limit.
export const MAX_REPLY_ORDER = 8_640_000_000_000_000
const REBASE_ABOVE = MAX_REPLY_ORDER / 2

export function replyOrderSeed(at: number): number {
  return Number.isSafeInteger(at) && at > 0 && at <= REBASE_ABOVE ? at : 0
}

function hasReplyIntents({ db }: OrchestrationDbConnection): boolean {
  return (
    db
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'bot_group_reply_intents'"
      )
      .get() !== undefined
  )
}

export function ensureBotGroupReplyIntents({ db }: OrchestrationDbConnection): void {
  db.exec(`CREATE TABLE IF NOT EXISTS bot_group_reply_intents (
      reply_order INTEGER PRIMARY KEY, session_id TEXT NOT NULL, turn_id TEXT NOT NULL,
      group_id TEXT NOT NULL, thread_id TEXT, after_sequence INTEGER NOT NULL, ended_at INTEGER NOT NULL,
      UNIQUE(session_id, turn_id));
    CREATE INDEX IF NOT EXISTS bot_group_reply_intents_group ON bot_group_reply_intents(group_id);
    CREATE TRIGGER IF NOT EXISTS bot_groups_drop_reply_intents AFTER DELETE ON bot_groups
      BEGIN DELETE FROM bot_group_reply_intents WHERE group_id = OLD.id; END;`)
  // An older build could persist an unsafe rowid. Rebase in SQLite before the driver reads it.
  if (
    db
      .prepare(`SELECT 1 FROM bot_group_reply_intents WHERE reply_order > ?
        UNION ALL SELECT 1 FROM bot_group_posted_replies WHERE reply_tie > ? AND typeof(reply_tie) = 'integer'
        LIMIT 1`)
      .get(REBASE_ABOVE, REBASE_ABOVE)
  ) {
    rebaseReplyOrders({ db })
  }
}

// Rank extreme ties and intent rowids together, leaving all ordinary reservations intact.
function rebaseReplyOrders(conn: OrchestrationDbConnection): number {
  const { db } = conn
  const now = replyOrderSeed(Date.now())
  let last = now
  runBotGroupTransaction.call(conn, () => {
    db.exec('CREATE TEMP TABLE bot_reply_orders(old INTEGER PRIMARY KEY, fresh INTEGER NOT NULL)')
    db.prepare(`WITH orders(old) AS (
        SELECT reply_order FROM bot_group_reply_intents WHERE reply_order > ?
        UNION SELECT reply_tie FROM bot_group_posted_replies WHERE reply_tie > ? AND typeof(reply_tie) = 'integer'
        UNION SELECT CASE WHEN ${validLatestOrder} THEN json_extract(latest, '$.tie') END FROM bot_group_sidebar
        UNION SELECT CASE WHEN ${validLatestOrder} THEN json_extract(latest, '$.replyTie') END FROM bot_group_sidebar),
      base(value) AS (SELECT max(?, coalesce(max(old), 0)) FROM orders WHERE old <= ?)
      INSERT INTO bot_reply_orders SELECT old, value + row_number() OVER (ORDER BY old)
      FROM orders, base WHERE old > ?`).run(now, now, now, REBASE_ABOVE, REBASE_ABOVE)
    db.exec(`UPDATE bot_group_posted_replies SET reply_tie = fresh
      FROM bot_reply_orders WHERE reply_tie = old`)
    for (const field of ['tie', 'replyTie']) {
      db.exec(`UPDATE bot_group_sidebar SET latest = json_set(latest, '$.${field}', fresh)
        FROM bot_reply_orders WHERE CASE WHEN ${validLatestOrder}
        THEN json_extract(latest, '$.${field}') END = old`)
    }
    // Move keys down in ascending order so no destination is still occupied.
    const move = db.prepare(
      'UPDATE bot_group_reply_intents SET reply_order = ? WHERE reply_order = ?'
    )
    const orders = db.prepare(
      'SELECT CAST(old AS TEXT) AS previous, fresh FROM bot_reply_orders ORDER BY old'
    )
    for (const row of orders.all()) {
      last = Number(row.fresh)
      move.run(last, String(row.previous))
    }
    db.exec('DROP TABLE temp.bot_reply_orders')
  })
  return last
}

const INTENT_COLUMNS =
  'session_id, turn_id, group_id, thread_id, after_sequence, reply_order, ended_at'

function intentFromRow(row: Record<string, unknown>): BotGroupReplyIntent {
  return {
    sessionId: String(row.session_id),
    turnId: String(row.turn_id),
    groupId: String(row.group_id),
    threadId: typeof row.thread_id === 'string' ? row.thread_id : undefined,
    after: Number(row.after_sequence),
    reply: Number(row.reply_order),
    endedAt: Number(row.ended_at)
  }
}

export function reserveBotGroupReplyIntent(
  this: OrchestrationDbConnection,
  intent: BotGroupReplyIntent,
  nativeTurnId?: string
): BotGroupReplyIntent | undefined {
  const { sessionId, turnId, groupId, threadId, after, reply, endedAt } = intent
  if (!Number.isSafeInteger(reply) || reply <= 0 || reply > MAX_REPLY_ORDER) {
    throw new RangeError('Invalid group reply order.')
  }
  if (nativeTurnId !== undefined) {
    this.db
      .prepare(`UPDATE OR IGNORE bot_group_reply_intents SET turn_id = ?, after_sequence = ?, ended_at = ?
      WHERE reply_order = ? AND ended_at = 0`)
      .run(nativeTurnId, after, endedAt, reply)
    return intent
  }
  const row = this.db
    .prepare(`INSERT INTO bot_group_reply_intents(${INTENT_COLUMNS})
    SELECT ?, ?, ?, ?, ?, ?, ? WHERE ? > 0 OR EXISTS (SELECT 1 FROM bot_group_mail_reply_wakes WHERE session_id = ?)
      OR EXISTS (SELECT 1 FROM bot_group_operations WHERE operation_id = substr(?, 6))
    ON CONFLICT(session_id, turn_id) DO UPDATE SET turn_id = excluded.turn_id RETURNING ${INTENT_COLUMNS}`)
    .get(
      sessionId,
      turnId,
      groupId,
      threadId ?? null,
      after,
      reply,
      endedAt,
      endedAt,
      sessionId,
      turnId
    )
  return row && intentFromRow(row)
}

export function listBotGroupReplyIntents(
  this: OrchestrationDbConnection,
  afterOrder: number,
  recoverWake = false
): BotGroupReplyIntent[] {
  const select = recoverWake
    ? `SELECT w.id AS reply_order, w.session_id, 'wake:' || o.operation_id AS turn_id,
        m.group_id, m.sequence AS after_sequence, json_extract(m.record, '$.threadId') AS thread_id,
        0 AS ended_at
      FROM bot_group_mail_reply_wakes w JOIN bot_group_messages m ON m.id = w.message_id
      JOIN bot_group_operations o ON o.operation_id = json_extract(m.record, '$.turns[0].operationId')
      WHERE w.id > ? AND NOT EXISTS (SELECT 1 FROM bot_group_reply_intents i
        WHERE i.session_id = w.session_id AND i.turn_id = 'wake:' || o.operation_id)
      ORDER BY w.id LIMIT 32`
    : `SELECT ${INTENT_COLUMNS} FROM bot_group_reply_intents WHERE reply_order > ? ORDER BY reply_order LIMIT 32`
  return this.db.prepare(select).all(afterOrder).map(intentFromRow)
}

/** Turns among the newest posts whose end was not saved, as a crash between the two leaves them. */
export function listBotGroupUnplacedTurns(this: OrchestrationDbConnection): BotGroupReplyIntent[] {
  return this.db
    .prepare(`SELECT m.group_id, m.sequence AS after_sequence, json_extract(m.record, '$.threadId') AS thread_id,
        json_extract(t.value, '$.sessionId') AS session_id,
        'wake:' || json_extract(t.value, '$.operationId') AS turn_id, 0 AS reply_order, 0 AS ended_at
      FROM (SELECT * FROM bot_group_messages ORDER BY sequence DESC LIMIT 200) m,
        json_each(m.record, '$.turns') t
      WHERE json_extract(t.value, '$.placed') IS 1 AND json_type(t.value, '$.reply') IS NULL
        AND json_type(t.value, '$.error') IS NULL AND json_extract(t.value, '$.revoked') IS NOT 1
      ORDER BY m.sequence`)
    .all()
    .map(intentFromRow)
}

/** Ends noted after `readThrough` were not in what `post`'s members were sent, so they go below it. */
export function moveBotGroupReplyIntentsBelow(
  this: OrchestrationDbConnection,
  post: { groupId: string; sequence: number },
  readThrough: number
): void {
  this.db
    .prepare(`UPDATE bot_group_reply_intents SET after_sequence = ?
      WHERE group_id = ? AND reply_order > ? AND ended_at > 0 AND after_sequence < ?`)
    .run(post.sequence, post.groupId, readThrough, post.sequence)
}

export function getBotGroupReplyIntentPlace(
  this: OrchestrationDbConnection,
  order: number
): number {
  const row = this.db
    .prepare('SELECT after_sequence FROM bot_group_reply_intents WHERE reply_order = ?')
    .get(order)
  return Number(row?.after_sequence ?? 0)
}

export function deleteBotGroupReplyIntent(this: OrchestrationDbConnection, order: number): void {
  this.db.prepare('DELETE FROM bot_group_reply_intents WHERE reply_order = ?').run(order)
}

// SQLite sorts text after numbers, so even a numeric string can pin the sidebar indefinitely.
function validOrderField(field: 'sequence' | 'tie' | 'replyTie', minimum = 0): string {
  return `(json_type(latest, '$.${field}') = 'integer'
    AND json_extract(latest, '$.${field}') BETWEEN ${minimum} AND ${field === 'sequence' ? Number.MAX_SAFE_INTEGER - 1 : MAX_REPLY_ORDER})`
}

export const validLatestOrder = `CASE WHEN json_valid(latest) THEN
  ${validOrderField('sequence')} AND ${validOrderField('tie', -1)}
  AND (json_type(latest, '$.replyTie') IS NULL OR ${validOrderField('replyTie')})
END`

export function storedBotGroupReplyOrder(this: OrchestrationDbConnection): number {
  const sidebar = this.db
    .prepare(
      `SELECT max(max(json_extract(latest, '$.tie'), coalesce(json_extract(latest, '$.replyTie'), 0))) AS reply_order
       FROM bot_group_sidebar WHERE ${validLatestOrder}`
    )
    .get()
  const stored = hasReplyIntents(this)
    ? this.db
        .prepare(
          `SELECT max(
            coalesce((SELECT max(reply_order) FROM bot_group_reply_intents WHERE reply_order <= ?), 0),
            coalesce((SELECT max(reply_tie) FROM bot_group_posted_replies WHERE reply_tie <= ?), 0)
          ) AS reply_order`
        )
        .get(MAX_REPLY_ORDER, MAX_REPLY_ORDER)
    : undefined
  const last = Math.max(Number(sidebar?.reply_order ?? 0), Number(stored?.reply_order ?? 0))
  return stored && last > REBASE_ABOVE ? rebaseReplyOrders(this) : last
}
