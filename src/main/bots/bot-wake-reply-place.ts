// Where a bot's background work started, for a turn that later starts on its own (that work finished)
// and so posts nothing by itself: the Slack thread or DM whose delivery opened the starting turn, as
// that turn's origin record (#486) also names it. Chats of their own only (a thread's, a DM's, a
// thread's inside a DM), never the bot's Chat, which answers many conversations.
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { ReplyTarget } from '../external-conversations/external-conversation-types'
import type { BotWakingPlace } from './bot-request-asker'
import { slackPlaceOf } from '../../shared/connectors/slack-mirror-state'

/** The thread or DM, when a message of its conversation opened or joined the running turn, as that
 *  turn's own record names it, and its origin record names that same Slack channel; null otherwise. */
export async function wakeReplyPlace(
  botId: string,
  target: ReplyTarget | null,
  // The messages the running turn's own record says it answered: its opener and each send steered
  // into it. None for no running turn; a turn the agent began on its own names no message, and no
  // newer message in the chat may stand in for one. Read only once the target could have a place.
  readAnswered: () => Promise<readonly AgentJournalRenderItem[]>,
  readOrigin: () => Promise<BotWakingPlace | null>
): Promise<{ place: string; laterTurn: true } | null> {
  if (
    !target ||
    target.bot?.kind !== 'bot' ||
    target.bot.botId !== botId ||
    target.key.source !== 'slack'
  ) {
    return null
  }
  // A channel thread, a DM, or a thread inside a DM; a bare channel is none of them.
  const slack = slackPlaceOf(target.key.externalId)
  if (!slack || !(await readAnswered()).some((item) => fromConversation(item, target))) {
    return null
  }
  const origin = await readOrigin()
  return origin?.source === 'slack' && origin.placeId === slack.channelId
    ? { place: target.place, laterTurn: true }
    : null
}

/** A message stamped with this conversation's delivery, or a continuation claiming its requests; a
 *  message typed in Orca carries neither. */
function fromConversation(item: AgentJournalRenderItem, target: ReplyTarget): boolean {
  const body = item.body.kind === 'message' ? item.body : null
  return [
    ...(body?.connectorDelivery ? [body.connectorDelivery] : []),
    ...(body?.connectorClaim?.origin ?? [])
  ].some(
    (stamp) =>
      stamp.conversation.source === target.key.source &&
      stamp.conversation.externalId === target.key.externalId
  )
}
