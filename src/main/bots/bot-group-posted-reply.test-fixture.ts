import type { BotGroupMessage, BotGroupReplyOrder } from '../../shared/bots/bot-group-schema'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'

/** An answer the way releases before this one saved it, beside its post. */
export function savePostedReply(
  { db }: OrchestrationDb,
  { id, groupId, threadId, turns }: BotGroupMessage,
  { after, reply, tie }: BotGroupReplyOrder
): void {
  const { frozenItems: _frozen, ...turn } = turns[0]!
  db.prepare(`INSERT INTO bot_group_posted_replies
    (operation_id, message_id, group_id, thread_id, after_sequence, reply_order, turn_excerpt, reply_tie)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
    turn.operationId,
    id,
    groupId,
    threadId ?? '',
    after,
    reply,
    JSON.stringify(turn),
    tie ?? null
  )
}
