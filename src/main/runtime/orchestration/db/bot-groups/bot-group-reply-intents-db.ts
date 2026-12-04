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

export function ensureBotGroupReplyIntents({ db }: OrchestrationDbConnection): void {
  db.exec(`CREATE TABLE IF NOT EXISTS bot_group_reply_intents (
      reply_order INTEGER PRIMARY KEY, session_id TEXT NOT NULL, turn_id TEXT NOT NULL,
      group_id TEXT NOT NULL, thread_id TEXT, after_sequence INTEGER NOT NULL, ended_at INTEGER NOT NULL,
      UNIQUE(session_id, turn_id));
    CREATE INDEX IF NOT EXISTS bot_group_reply_intents_group ON bot_group_reply_intents(group_id);
    CREATE TRIGGER IF NOT EXISTS bot_groups_drop_reply_intents AFTER DELETE ON bot_groups
      BEGIN DELETE FROM bot_group_reply_intents WHERE group_id = OLD.id; END;`)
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
  intent: BotGroupReplyIntent
): BotGroupReplyIntent | undefined {
  const { sessionId, turnId, groupId, threadId, after, reply, endedAt } = intent
  if (
    !this.db
      .prepare('SELECT 1 FROM bot_group_mail_reply_wakes WHERE session_id = ? LIMIT 1')
      .get(sessionId)
  ) {
    return undefined
  }
  const inserted = this.db
    .prepare(`INSERT INTO bot_group_reply_intents(${INTENT_COLUMNS})
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(session_id, turn_id) DO NOTHING`)
    .run(sessionId, turnId, groupId, threadId ?? null, after, reply, endedAt)
  if (Number(inserted.changes) > 0) {
    return intent
  }
  const row = this.db
    .prepare(`SELECT ${INTENT_COLUMNS} FROM bot_group_reply_intents
    WHERE session_id = ? AND turn_id = ?`)
    .get(sessionId, turnId)
  return row ? intentFromRow(row) : intent
}

export function listBotGroupReplyIntents(
  this: OrchestrationDbConnection,
  afterOrder: number
): BotGroupReplyIntent[] {
  return this.db
    .prepare(
      `SELECT ${INTENT_COLUMNS}
      FROM bot_group_reply_intents WHERE reply_order > ? ORDER BY reply_order LIMIT 32`
    )
    .all(afterOrder)
    .map(intentFromRow)
}

export function deleteBotGroupReplyIntent(this: OrchestrationDbConnection, order: number): void {
  this.db.prepare('DELETE FROM bot_group_reply_intents WHERE reply_order = ?').run(order)
}

export function storedBotGroupReplyOrder(this: OrchestrationDbConnection): number {
  const row = this.db
    .prepare(`SELECT max(
    coalesce((SELECT max(reply_order) FROM bot_group_posted_replies), 0),
    coalesce((SELECT max(reply_order) FROM bot_group_reply_intents), 0),
    coalesce((SELECT max(json_extract(latest, '$.tie')) FROM bot_group_sidebar WHERE json_valid(latest)), 0)
  ) AS reply_order`)
    .get()
  return Number(row?.reply_order ?? 0)
}
