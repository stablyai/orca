import { BOT_CHAT_ID_PREFIX } from '../../shared/bots/bot-chat-row'
import type { BotChatContextResult, BotChatContextScope } from '../../shared/bots/bot-chat-context'

const HEARS: Record<BotChatContextScope, string> = {
  all: 'its other recent chats and all live work',
  own: 'only the items and workers it is involved in',
  none: 'nothing of its other chats or live work'
}

export function formatBotChatContext(result: BotChatContextResult, changed: boolean): string {
  const lead = changed ? 'Set: ' : ''
  const fallback = `${result.bot}'s default: ${result.botDefault} (${HEARS[result.botDefault]}).`
  if (!result.chat) {
    return `${lead}${fallback}`
  }
  const { id, scope, own } = result.chat
  const why = own ? 'its own choice' : `${result.bot}'s default`
  const next = changed ? ' From its next turn.' : ''
  return `${lead}chat ${BOT_CHAT_ID_PREFIX}${id} hears ${scope}: ${HEARS[scope]} (${why}).${next}\n${fallback}`
}
