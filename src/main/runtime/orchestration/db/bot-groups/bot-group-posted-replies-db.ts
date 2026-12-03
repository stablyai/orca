import type {
  BotGroupMessage,
  BotGroupReplyOrder
} from '../../../../../shared/bots/bot-group-schema'
import type { BotGroupReplyRefresh } from '../../../../../shared/bots/bot-group-command-schemas'
import type { OrchestrationDbConnection } from '../orchestration-db'
import { messageRowFromDb, POSTED_REPLY_COLUMNS } from './bot-group-messages-db'

const REPLY_WAKES = `SELECT m.sequence, m.record, ${POSTED_REPLY_COLUMNS}
  FROM bot_group_posted_replies p JOIN bot_group_messages m ON m.id = p.message_id
  WHERE p.group_id = ? AND p.thread_id = ?`

/** Wakes from older history whose replies belong on this page or arrived since it was read. */
export function listBotGroupRoomReplyWakes(
  this: OrchestrationDbConnection,
  groupId: string,
  threadId: string | undefined,
  firstSequence: number,
  beforeSequence: number | undefined,
  refresh: BotGroupReplyRefresh | undefined
): { wakes: BotGroupMessage[]; replyCursor?: number } {
  const scope = [groupId, threadId ?? ''] as const
  const wakes = this.db
    .prepare(`${REPLY_WAKES} AND p.after_sequence >= ? AND p.after_sequence < ? AND m.sequence < ?`)
    .all(...scope, firstSequence, beforeSequence ?? Number.MAX_SAFE_INTEGER, firstSequence)
  if (beforeSequence !== undefined) {
    return { wakes: wakes.map((row) => messageRowFromDb(this, row)) }
  }
  const latest = this.db
    .prepare(
      'SELECT max(id) AS id FROM bot_group_posted_replies WHERE group_id = ? AND thread_id = ?'
    )
    .get(...scope)
  const replyCursor = Number(latest?.id ?? 0)
  // Commit order lets a delayed journal read publish into a page the reader already loaded.
  const updates =
    refresh && refresh.throughSequence >= firstSequence && refresh.afterId < replyCursor
      ? this.db
          .prepare(`${REPLY_WAKES} AND p.id > ? AND p.after_sequence < ?`)
          .all(...scope, refresh.afterId, firstSequence)
      : []
  return { wakes: wakes.concat(updates).map((row) => messageRowFromDb(this, row)), replyCursor }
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
