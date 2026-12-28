// Settles finished member turn replies onto their group messages so later posts quote them without
// reopening member chats on every send.
import {
  botGroupCompletedText,
  botGroupTurnEndFields,
  botGroupTurnReplyText,
  type BotGroupMessage,
  type BotGroupTurn
} from '../../../shared/bots/groups/bot-group'
import type { BotGroupTurnStretch } from '../../../shared/bots/groups/bot-group-turn-takeovers'
import { isQuietBotResult, stripQuietBotMarker } from '../../../shared/bot-quiet-result'
import { botChatReads } from '../chats/bot-chat-reads'
import { botGroupRoomTakesOver } from './bot-group-follow-up-delivery'
import type { BotGroupRuntime } from './bot-group-runtime'
import { groupTurnRanOn } from './bot-group-turn-agent'

/** Each finished turn's reply text, keyed by operation: saved when the turn ended, or a retired
 *  member's from its frozen rows. Only turns saved before replies were read their member's chat. */
export async function completedGroupReplies(
  groups: BotGroupRuntime,
  messages: readonly BotGroupMessage[],
  /** Its room, whose person posts take over turns they join; absent, none does. */
  room?: Pick<BotGroupMessage, 'groupId' | 'threadId'>,
  isCurrent: () => boolean = () => true,
  neverReached?: Set<string>
): Promise<Map<string, string>> {
  const turns = messages.flatMap((message) => message.turns)
  const unsaved = Map.groupBy(
    turns.filter((turn) => turn.reply === undefined && !turn.frozenItems && !turn.error),
    (turn) => turn.sessionId
  )
  const reads = botChatReads(groups.runtime)
  const takesOver = room ? botGroupRoomTakesOver(groups, room) : undefined
  const read = new Map<string, BotGroupTurnStretch>()
  for (const [sessionId, sessionTurns] of unsaved) {
    const items = await reads.turnItems(sessionId, sessionTurns, undefined, takesOver, neverReached)
    if (!isCurrent()) {
      return new Map()
    }
    for (const [operationId, stretch] of items) {
      read.set(operationId, stretch)
    }
  }
  // Only awaiting a chat read lets an answer, error or reply land since the page was read.
  const current = unsaved.size === 0 ? messages : messages.map(({ id }) => groups.store.message(id))
  const answers = new Map(
    current
      .flatMap((message) => message?.turns ?? [])
      .map((turn) => [turn.operationId, turn.answer])
  )
  // Its own end saves it, below any post sent before that; quoting it here would show it twice.
  const savedByEnd = new Set(
    messages.flatMap(({ mailFollowUp, turns }) =>
      turns.flatMap((turn) => (turn.placed || mailFollowUp ? turn.operationId : []))
    )
  )
  const awaited = (turn: BotGroupTurn) =>
    savedByEnd.has(turn.operationId) && turn.reply === undefined && !turn.frozenItems
  const replies = new Map<string, string>()
  const completed = new Map<string, string>()
  for (const turn of turns) {
    if (awaited(turn)) {
      continue
    }
    const rawReply =
      turn.reply === undefined
        ? botGroupCompletedText(turn.frozenItems ?? read.get(turn.operationId)?.items ?? [])
        : turn.reply
    const reply = rawReply && isQuietBotResult(rawReply) ? null : rawReply
    if (reply) {
      replies.set(turn.operationId, reply)
    }
    // An answer to a member's request went by mail; the room history carries it too.
    const text = botGroupTurnReplyText(
      reply ? stripQuietBotMarker(reply) : reply,
      answers.get(turn.operationId) ?? turn.answer
    )
    if (text) {
      completed.set(turn.operationId, text)
    }
  }
  // What a read settles is saved too, so the next post reads that chat no more: the reply, or null
  // for a turn that ended without one (stopped, failed). Saved on the message as it stands now.
  const settled = new Map<
    string,
    Pick<
      BotGroupTurn,
      'reply' | 'outcome' | 'durationMs' | 'endedAt' | 'continuedBy' | 'openerKeepsTurn'
    > & { agent?: BotGroupTurn['agent'] }
  >()
  for (const [operationId, { items, continuedBy, openerKeepsTurn }] of read) {
    const row = items.find((item) => item.body.kind === 'turn' && item.body.state !== 'running')
    if (replies.has(operationId) || row) {
      const end = row ? botGroupTurnEndFields(row) : {}
      const agent = row && groupTurnRanOn(items, row.itemId)
      settled.set(operationId, {
        ...(agent ? { agent } : {}),
        reply: replies.get(operationId) ?? null,
        ...(continuedBy ? { continuedBy } : {}),
        // The opener keeps how this turn ended.
        ...(openerKeepsTurn ? { openerKeepsTurn, endedAt: end.endedAt } : end)
      })
    }
  }
  const found = (turn: BotGroupTurn) =>
    turn.reply === undefined &&
    settled.has(turn.operationId) &&
    (!savedByEnd.has(turn.operationId) || settled.get(turn.operationId)?.openerKeepsTurn === true)
  const changedGroups = new Set<string>()
  for (const message of current) {
    if (message?.turns.some(found)) {
      groups.store.update({
        ...message,
        turns: message.turns.map((turn) =>
          found(turn) ? { ...turn, ...settled.get(turn.operationId) } : turn
        )
      })
      changedGroups.add(message.groupId)
    }
  }
  for (const groupId of changedGroups) {
    groups.changed(groupId)
  }
  return completed
}
