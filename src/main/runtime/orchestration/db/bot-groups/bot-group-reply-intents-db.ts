import type { OrchestrationDbConnection } from '../orchestration-db'

export type BotGroupReplyIntent = {
  sessionId: string
  turnId: string
  groupId: string
  threadId: string | undefined
  after: number
  reply: number
  endedAt: number
}

// Reply ties come from epoch milliseconds. Allow the entire JavaScript Date range.
const MAX_DATE_MS = 8_640_000_000_000_000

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
      .prepare('SELECT 1 FROM bot_group_reply_intents WHERE reply_order > ? LIMIT 1')
      .get(MAX_DATE_MS)
  ) {
    const base = Math.max(Date.now(), storedBotGroupReplyOrder.call({ db }, MAX_DATE_MS))
    db.prepare(`WITH fixes AS MATERIALIZED (
        SELECT reply_order, row_number() OVER (ORDER BY reply_order) AS offset
        FROM bot_group_reply_intents WHERE reply_order > ?)
      UPDATE bot_group_reply_intents AS i SET reply_order = ? + fixes.offset
      FROM fixes WHERE i.reply_order = fixes.reply_order`).run(MAX_DATE_MS, base)
  }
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
  if (!Number.isSafeInteger(reply) || reply <= 0) {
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
    ON CONFLICT(session_id, turn_id) DO UPDATE SET turn_id = excluded.turn_id RETURNING ${INTENT_COLUMNS}`)
    .get(sessionId, turnId, groupId, threadId ?? null, after, reply, endedAt, endedAt, sessionId)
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

export function deleteBotGroupReplyIntent(this: OrchestrationDbConnection, order: number): void {
  this.db.prepare('DELETE FROM bot_group_reply_intents WHERE reply_order = ?').run(order)
}

// SQLite sorts text after numbers, so even a numeric string can pin the sidebar indefinitely.
function validOrderField(field: 'sequence' | 'tie' | 'replyTie', minimum = 0): string {
  return `(json_type(latest, '$.${field}') = 'integer'
    AND json_extract(latest, '$.${field}') BETWEEN ${minimum} AND ${field === 'sequence' ? Number.MAX_SAFE_INTEGER - 1 : MAX_DATE_MS})`
}

export const validLatestOrder = `CASE WHEN json_valid(latest) THEN
  ${validOrderField('sequence')} AND ${validOrderField('tie', -1)}
  AND (json_type(latest, '$.replyTie') IS NULL OR ${validOrderField('replyTie')})
END`

export function storedBotGroupReplyOrder(
  this: OrchestrationDbConnection,
  maxIntentOrder = Number.MAX_SAFE_INTEGER
): number {
  const sidebar = this.db
    .prepare(
      `SELECT max(max(json_extract(latest, '$.tie'), coalesce(json_extract(latest, '$.replyTie'), 0))) AS reply_order
       FROM bot_group_sidebar WHERE ${validLatestOrder}`
    )
    .get()
  const intents = hasReplyIntents(this)
    ? this.db
        .prepare(
          'SELECT max(reply_order) AS reply_order FROM bot_group_reply_intents WHERE reply_order <= ?'
        )
        .get(maxIntentOrder)
    : undefined
  return Math.max(Number(sidebar?.reply_order ?? 0), Number(intents?.reply_order ?? 0))
}
