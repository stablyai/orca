// Promoting an existing chat to the Home Chat: the one it replaces stops and stays in history.
import type { Bot } from '../../shared/bot-types'
import { carryQueuedMessages } from './bot-chat-queued-carry'
import type { BotChatDependencies, BotChatHost } from './bot-chat-session'
import { nameNewHome } from './bot-home-chat-name'
import { InvalidArgumentError } from '../runtime/rpc/core'

export async function promoteBotChat(input: {
  deps: Pick<BotChatDependencies, 'bots' | 'closeChat' | 'dropUnreadMail'>
  host: BotChatHost
  bot: Bot
  sessionId: string
  /** The chat this call came from, when it came from one; checked again under the bot's lock. */
  callerSessionId: string | null
  show: (bot: Bot, sessionId: string) => Promise<string>
}): Promise<string> {
  const { deps, host, bot, sessionId, callerSessionId, show } = input
  if (callerSessionId !== null && callerSessionId !== bot.chatSessionId) {
    throw new InvalidArgumentError(
      'Only the bot’s own Home Chat can make another chat its Home Chat.'
    )
  }
  if (bot.chatSessionId === sessionId) {
    return show(bot, sessionId)
  }
  const target = host.deps.store.getConversation(sessionId)
  if (!target) {
    throw new Error('bot_chat_not_found')
  }
  // A send with no --chat replaces a Home Chat that runs another agent, ending it.
  if (target.provider !== bot.agent) {
    throw new InvalidArgumentError(
      `That chat runs ${target.provider}; only a ${bot.agent} chat can be this bot’s Home Chat.`
    )
  }
  const replaced = bot.chatSessionId
  if (replaced && host.deps.store.getConversation(replaced)) {
    const closed = await deps.closeChat(replaced)
    if (!closed.stopped) {
      throw new Error(`bot_chat_close_failed: ${closed.reason ?? 'unknown'}`)
    }
  }
  // The owner's Home: `of: 'owner'` is the first-class case of the per-person Home model.
  await deps.bots.setHome(bot.id, 'owner', sessionId)
  await carryQueuedMessages(host, replaced, sessionId)
  await deps.dropUnreadMail(bot, replaced)
  await nameNewHome(host, { ...bot, chatSessionId: sessionId }, 'owner', sessionId, replaced)
  return show(bot, sessionId)
}
