import type { Automation } from '../../../../../shared/automations/automation-definition'
import { botGroupRoomSeatOfTarget } from '../../../../../shared/bots/groups/bot-group'
import {
  lineageLiveSession,
  readAgentSessionRecordStore
} from '../../../orchestration/addressing/session-lineage/structured-session-lineage'

/** The automation with its bot chat titled as the chat is named now; the saved title stands while the
 *  chat can't be read or has no name. A group room seat keeps the room title saved with it. */
export function withLiveBotChatTitle<A extends Pick<Automation, 'bot'>>(automation: A): A {
  const { bot } = automation
  const store = bot?.chat && !botGroupRoomSeatOfTarget(bot) ? readAgentSessionRecordStore() : null
  if (!bot?.chat || !store) {
    return automation
  }
  const title = lineageLiveSession(store, bot.chat.sessionId)?.conversationName
  return title && title !== bot.chat.title
    ? { ...automation, bot: { ...bot, chat: { ...bot.chat, title } } }
    : automation
}
