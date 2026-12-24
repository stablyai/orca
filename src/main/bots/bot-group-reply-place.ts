import { stripQuietBotMarker } from '../../shared/bot-quiet-result'
import {
  botGroupTurnReplyText,
  type BotGroupMessage,
  type BotGroupTurn
} from '../../shared/bots/bot-group'
import type { BotGroupPostedReply, BotGroupReplyOrder } from '../../shared/bots/bot-group-schema'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import type { BotGroupReplyIntent } from '../runtime/orchestration/db/bot-groups/bot-group-reply-intents-db'
import type { BotGroupRuntime } from './bot-group-runtime'

const QUESTION_WORDS_LIMIT = 200

/** Saves where a turn's end stands in its room, with the first words of the person's post it serves.
 *  Call inside the store's transaction; false when that end already has its place. */
export function placeGroupReply(
  groups: Pick<BotGroupRuntime, 'store'>,
  message: BotGroupMessage,
  turn: BotGroupTurn,
  order: BotGroupReplyOrder
): boolean {
  const { rootRequestId = message.id } = message
  const root = rootRequestId === message.id ? message : groups.store.message(rootRequestId)
  const words = (root?.text.trim() || root?.images?.[0]?.name || '').replace(/\s+/g, ' ')
  const mention = `@${turn.botName} `
  const text = words.startsWith(mention) ? words.slice(mention.length) : words
  const question =
    root?.author.kind === 'owner'
      ? { id: root.id, text: sliceAtCodeUnitLimit(text, QUESTION_WORDS_LIMIT) }
      : undefined
  return groups.store.roomReplies.postBotGroupReply(message, order, turn, question)
}

/** Where the end `intent` noted stands: below what the room held then, or at `anchor`, which its time
 *  gives when only the journal knew it. */
export function endedReplyOrder(
  groups: Pick<BotGroupRuntime, 'store'>,
  intent: BotGroupReplyIntent,
  source: BotGroupMessage,
  ended: { turnId: string; at: number; anchor?: number }
): BotGroupReplyOrder {
  const { at, anchor } = ended
  const newest =
    anchor ?? newestRoomSequence(groups, source, groups.store.replyIntentPlace(intent.reply) + 1)
  const after = Math.max(source.sequence, newest)
  if (anchor !== undefined) {
    // Rollback reads this same intent by its native turn after the settled wake is gone.
    groups.store.reserveReplyIntent({ ...intent, after, endedAt: at }, ended.turnId)
  }
  return { after, reply: at, tie: intent.reply }
}

/** The newest line of a room, before `before` when given. */
export function newestRoomSequence(
  groups: Pick<BotGroupRuntime, 'store'>,
  { groupId, threadId }: Pick<BotGroupMessage, 'groupId' | 'threadId'>,
  before?: number
): number {
  return groups.store.roomMessages(groupId, threadId, 1, before)[0]?.sequence ?? 0
}

/** Every end placed from line `first` on, in posted order; `completed` gains the words of those whose
 *  own post is older. */
export function placedGroupReplies(
  groups: Pick<BotGroupRuntime, 'store'>,
  { groupId, threadId }: Pick<BotGroupMessage, 'groupId' | 'threadId'>,
  first: number,
  completed: Map<string, string>
): BotGroupPostedReply[] {
  const placed: BotGroupPostedReply[] = []
  const range = { first, last: Number.MAX_SAFE_INTEGER, throughId: Number.MAX_SAFE_INTEGER }
  let after: { anchor: number; id: number } | undefined
  for (let more = true; more;) {
    more = false
    const ends = groups.store.roomReplies.listBotGroupRoomReplyWakes(groupId, threadId, {
      ...range,
      after
    })
    for (const { position, reply } of ends) {
      more = true
      after = position
      if (!reply) {
        continue
      }
      placed.push(reply)
      const { operationId, reply: words, answer } = reply.turn
      const text = botGroupTurnReplyText(words && stripQuietBotMarker(words), answer)
      if (text && !completed.has(operationId)) {
        completed.set(operationId, text)
      }
    }
  }
  return placed.sort(
    ({ order: a }, { order: b }) =>
      a.after - b.after || a.reply - b.reply || (a.tie ?? 0) - (b.tie ?? 0)
  )
}
