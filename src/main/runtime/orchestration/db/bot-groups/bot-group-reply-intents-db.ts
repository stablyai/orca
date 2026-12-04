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

function hasReplyIntents({ db }: OrchestrationDbConnection): boolean {
  return (
    db
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'bot_group_reply_intents'"
      )
      .get() !== undefined
  )
}

export function listBotGroupReplyIntents(
  this: OrchestrationDbConnection,
  afterOrder: number
): BotGroupReplyIntent[] {
  if (!hasReplyIntents(this)) {
    return []
  }
  return this.db
    .prepare(
      `SELECT session_id, turn_id, group_id, thread_id, after_sequence, reply_order, ended_at
      FROM bot_group_reply_intents WHERE reply_order > ? ORDER BY reply_order LIMIT 32`
    )
    .all(afterOrder)
    .map((row) => ({
      sessionId: String(row.session_id),
      turnId: String(row.turn_id),
      groupId: String(row.group_id),
      threadId: typeof row.thread_id === 'string' ? row.thread_id : undefined,
      after: Number(row.after_sequence),
      reply: Number(row.reply_order),
      endedAt: Number(row.ended_at)
    }))
}

export function deleteBotGroupReplyIntent(this: OrchestrationDbConnection, order: number): void {
  this.db.prepare('DELETE FROM bot_group_reply_intents WHERE reply_order = ?').run(order)
}

export function storedBotGroupReplyOrder(this: OrchestrationDbConnection): number {
  const sidebar = this.db
    .prepare(
      "SELECT max(json_extract(latest, '$.tie')) AS reply_order FROM bot_group_sidebar WHERE json_valid(latest)"
    )
    .get()
  const intents = hasReplyIntents(this)
    ? this.db.prepare('SELECT max(reply_order) AS reply_order FROM bot_group_reply_intents').get()
    : undefined
  return Math.max(Number(sidebar?.reply_order ?? 0), Number(intents?.reply_order ?? 0))
}
