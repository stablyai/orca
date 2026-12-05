import {
  rankNativeChatRoomMembers,
  type NativeChatMentionHit
} from '../../../../../../shared/native-chat/input/native-chat-room-mentions'

/** A bot's chat that the `@` list can name directly, without opening the bot first. */
export type NativeChatNamedChat<Chat extends { id: string; title: string }> = {
  botId: string
  botName: string
  chat: Chat
}

export type NativeChatChatNameMatch<Chat extends { id: string; title: string }> =
  NativeChatNamedChat<Chat> & { value: string; hits: readonly NativeChatMentionHit[] }

// The `@` list holds strings (bots, files); a chat row's string starts with a character no name has.
const CHAT_VALUE_PREFIX = '\u0000bot-chat:'
const CHAT_NAME_MATCH_LIMIT = 8

/** The `@` list's string for a bot's chat. */
export function nativeChatNamedChatValue(botId: string, chatId: string): string {
  return `${CHAT_VALUE_PREFIX}${botId}:${chatId}`
}

/** The chats whose name matches `query` the way bot names match: by the start of a word, best first.
 *  An empty query lists none, so bare `@` still shows only the bots. */
export function nativeChatChatNameMatches<Chat extends { id: string; title: string }>(
  chats: readonly NativeChatNamedChat<Chat>[],
  query: string
): NativeChatChatNameMatch<Chat>[] {
  if (query.trim() === '' || chats.length === 0) {
    return []
  }
  const byValue = new Map(
    chats.map((named) => [nativeChatNamedChatValue(named.botId, named.chat.id), named])
  )
  const members = [...byValue].map(([key, named]) => ({ key, name: named.chat.title }))
  // Chats have no detail line, so only name matches come back.
  return rankNativeChatRoomMembers(members, query)
    .matches.slice(0, CHAT_NAME_MATCH_LIMIT)
    .flatMap((match) => {
      const named = byValue.get(match.value)
      return named ? [{ ...named, value: match.value, hits: match.nameHits }] : []
    })
}
