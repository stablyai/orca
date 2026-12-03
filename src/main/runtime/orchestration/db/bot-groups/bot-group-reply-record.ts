import type { BotGroupMessage } from '../../../../../shared/bots/bot-group-schema'
import type { OrchestrationDbConnection } from '../orchestration-db'

export function storedReplyPlacement(row: Record<string, unknown>): BotGroupMessage['postedReply'] {
  return typeof row.operation_id === 'string'
    ? {
        operationId: row.operation_id,
        after: Number(row.after_sequence),
        reply: Number(row.reply_order)
      }
    : undefined
}

export function recordMailWake(
  conn: OrchestrationDbConnection,
  message: Omit<BotGroupMessage, 'sequence'>
): void {
  if (message.mailFollowUp && message.turns[0]) {
    conn.db
      .prepare(
        'INSERT OR IGNORE INTO bot_group_mail_reply_wakes(message_id, session_id) VALUES (?, ?)'
      )
      .run(message.id, message.turns[0].sessionId)
  }
}
