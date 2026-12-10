// Where a bot's background work started, for a turn that later starts on its own (that work finished)
// and so posts nothing by itself: the Slack thread or DM whose delivery opened the starting turn, as
// that turn's origin record (#486) also names it. Chats of their own only (a thread's, a DM's, a
// thread's inside a DM), never the bot's Chat, which answers many conversations.
import type { ReplyTarget } from '../external-conversations/external-conversation-types'
import type { BotWakingPlace } from './bot-request-asker'
import { slackPlaceOf } from '../../shared/connectors/slack-mirror-state'
import { parseTelegramConversationExternalId } from '../telegram/telegram-addressing'

/** The thread or DM, when a message of its conversation opened or joined the running turn, as that
 *  turn's own record names it, and its origin record names that same Slack channel; null otherwise. */
export async function wakeReplyPlace(
  botId: string,
  target: ReplyTarget | null,
  // Whether the running turn's own record answered a message of `conversation`: its opener or a
  // send steered into it. False for no running turn; a turn the agent began on its own names no
  // message, and no newer message in the chat may stand in for one. Read only once the target
  // could have a place.
  answersConversation: (conversation: ReplyTarget['key']) => Promise<boolean>,
  readOrigin: () => Promise<BotWakingPlace | null>
): Promise<{ place: string; laterTurn: true } | null> {
  if (
    !target ||
    target.bot?.kind !== 'bot' ||
    target.bot.botId !== botId ||
    (target.key.source !== 'slack' && target.key.source !== 'telegram')
  ) {
    return null
  }
  if (target.key.source === 'telegram') {
    const tg = parseTelegramConversationExternalId(target.key.externalId)
    if (!tg || !(await answersConversation(target.key))) {
      return null
    }
    const origin = await readOrigin()
    return origin?.source === 'telegram' &&
      (origin.placeId === String(tg.chatId) || origin.placeId === target.place)
      ? { place: target.place, laterTurn: true }
      : null
  }
  // A channel thread, a DM, or a thread inside a DM; a bare channel is none of them.
  const slack = slackPlaceOf(target.key.externalId)
  if (!slack || !(await answersConversation(target.key))) {
    return null
  }
  const origin = await readOrigin()
  return origin?.source === 'slack' && origin.placeId === slack.channelId
    ? { place: target.place, laterTurn: true }
    : null
}
