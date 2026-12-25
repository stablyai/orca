// The room line of a turn a member started by itself, as when its background work ends.
import {
  botGroupCompletedReply,
  botGroupTurnItems,
  botGroupTurnOperation,
  type BotGroupMessage
} from '../../shared/bots/bot-group'
import { isQuietBotResult } from '../../shared/bot-quiet-result'
import type { BotGroupTakesOver, GroupJournal } from '../../shared/bots/bot-group-turn-takeovers'
import { botGroupTurnContinued, ownTurnOpener } from '../../shared/bots/bot-group-turn-operations'
import { requireStructuredHost } from './bot-chat-session'
import { continuedRequest } from './bot-group-late-answer'
import { rootOf } from './bot-group-mail-root'
import type { BotGroupRuntime } from './bot-group-runtime'
import { turnGroupOperation } from './bot-group-turn-operation'

/** The line to save for such a turn, under the request whose work it reports when the agent recorded
 *  that; null when the turn answers a post, said nothing, or a person stopped the request the member served. */
export async function ownTurnLine(
  groups: BotGroupRuntime,
  sessionId: string,
  snapshot: GroupJournal,
  turnItemId: string,
  takesOver: BotGroupTakesOver
): Promise<Omit<BotGroupMessage, 'sequence'> | null> {
  const opener = ownTurnOpener(snapshot, turnItemId)
  if (!opener || groups.store.operationMessage(turnItemId)) {
    return null
  }
  const reply = botGroupCompletedReply(botGroupTurnItems(snapshot, turnItemId, [], takesOver))?.text
  if (!reply || isQuietBotResult(reply)) {
    return null
  }
  const body = snapshot.items.find(({ itemId }) => itemId === opener)?.body
  const origin = body?.kind === 'turn' ? body.originTurnItemId : undefined
  const host = await requireStructuredHost(groups.runtime, { refuseDuringShutdown: true })
  const reads = await host.journalReads(sessionId)
  const started = origin
    ? (await reads.operationWindow({ itemIds: [origin], throughAnchoredTurns: true })).snapshot
    : null
  // Two posts one turn answered: which of them started the work is not known.
  const known =
    origin && started && !botGroupTurnContinued(started, origin, takesOver).length
      ? botGroupTurnOperation(started, origin)
      : null
  const served = known ?? (await turnGroupOperation(groups, sessionId, reads, turnItemId))
  const owner = groups.store.memberOf(sessionId)
  const bot = groups.runtime.bots.list().find(({ id }) => id === owner?.member.botId)
  const source = served ? groups.store.operationMessage(served) : null
  if (
    !owner ||
    !bot ||
    (source && rootOf(source).rootSequence <= (owner.member.stoppedThroughSequence ?? 0))
  ) {
    return null
  }
  const { id: botId, name: botName, avatar, avatarColor, avatarOutfit, agent } = bot
  return {
    id: `own:${turnItemId}`,
    groupId: owner.group.id,
    ...(owner.threadId ? { threadId: owner.threadId } : {}),
    author: { kind: 'bot', id: botId, name: botName },
    text: '',
    createdAt: Date.now(),
    ...(known && source
      ? continuedRequest(groups, rootOf(source))
      : { fromReports: true as const }),
    turns: [
      {
        operationId: turnItemId,
        botId,
        botName,
        avatar,
        ...(avatarColor ? { avatarColor } : {}),
        ...(avatarOutfit ? { avatarOutfit } : {}),
        agent,
        sessionId,
        mailbox: true,
        placed: true
      }
    ]
  }
}
