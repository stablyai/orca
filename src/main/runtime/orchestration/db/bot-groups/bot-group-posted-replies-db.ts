import type {
  BotGroupMessage,
  BotGroupReplyOrder
} from '../../../../../shared/bots/bot-group-schema'
import type { OrchestrationDbConnection } from '../orchestration-db'
import { messageRowFromDb, POSTED_REPLY_COLUMNS } from './bot-group-messages-db'

/** Mail wakes outside the page whose finished replies posted within it. */
export function listBotGroupRoomReplyWakes(
  this: OrchestrationDbConnection,
  groupId: string,
  threadId: string | undefined,
  firstSequence: number,
  beforeSequence = Number.MAX_SAFE_INTEGER
): BotGroupMessage[] {
  return this.db
    .prepare(
      `SELECT m.sequence, m.record, ${POSTED_REPLY_COLUMNS}
         FROM bot_group_posted_replies p JOIN bot_group_messages m ON m.id = p.message_id
         WHERE p.group_id = ? AND p.thread_id = ? AND p.after_sequence >= ?
         AND p.after_sequence < ? AND m.sequence < ?`
    )
    .all(groupId, threadId ?? '', firstSequence, beforeSequence, firstSequence)
    .map((row) => messageRowFromDb(this, row))
}

export function postBotGroupReply(
  this: OrchestrationDbConnection,
  message: Pick<BotGroupMessage, 'id' | 'groupId' | 'threadId'>,
  operationId: string,
  order: BotGroupReplyOrder
): void {
  this.db
    .prepare(
      `INSERT INTO bot_group_posted_replies
       (operation_id, message_id, group_id, thread_id, after_sequence, reply_order)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(operationId, message.id, message.groupId, message.threadId ?? '', order.after, order.reply)
}
