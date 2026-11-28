// The thread a bot's turn was answering when it made an automation, recorded on the target so the
// host routes it to answer there (bot-automation-origin-thread.ts).
import type { AutomationOriginThread } from '../../../../../shared/automation-bot-target'
import { botOfSession } from '../../../../bots/bot-session-tabs'
import { runtimeChatHost } from '../../../../external-conversations/external-conversation-chat'
import { chatConversation } from '../../../../external-conversations/external-conversation-links'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { readBotChats } from '../bots-chats'
import { slackPlaceOf } from '../../../../../shared/connectors/slack-mirror-state'

/** The Slack channel thread the bot's own chat (not its Home Chat) answers, when its running turn
 *  is that thread's; null otherwise. */
export async function creatorThreadOf(
  runtime: OrcaRuntimeService,
  caller: string,
  botId: string,
  /** The caller's own chat when it was already looked up (a wait moved into it), so the bot's
   *  chats aren't read again. */
  knownChat?: string
): Promise<AutomationOriginThread | null> {
  const seam = runtime.getExternalConversationSeam()
  const bot = seam ? botOfSession(runtime.bots, caller) : null
  if (!seam || bot?.id !== botId) {
    return null
  }
  const chatId =
    knownChat ??
    (await readBotChats(runtime, bot, caller)).find((chat) => chat.self && !chat.home)?.id
  if (!chatId || !seam.conversationTurn(runtimeChatHost(runtime), chatId)) {
    return null
  }
  const conversation = chatConversation(runtime.requireStore(), chatId)
  // A Slack channel's thread only: a DM, or another connector's conversation, behaves as on main.
  const slack =
    conversation?.key.source === 'slack' ? slackPlaceOf(conversation.key.externalId) : null
  return conversation && slack?.threadTs && !slack.channelId.startsWith('D')
    ? {
        ...conversation.key,
        ...(conversation.place ? { place: conversation.place } : {}),
        sessionId: chatId
      }
    : null
}
