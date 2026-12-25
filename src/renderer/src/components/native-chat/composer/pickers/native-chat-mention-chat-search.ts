import {
  fold,
  nativeChatRoomNameMatches,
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
const WORD = /[\p{L}\p{N}\p{M}]+/gu

/** The `@` list's string for a bot's chat. */
export function nativeChatNamedChatValue(botId: string, chatId: string): string {
  return `${CHAT_VALUE_PREFIX}${botId}:${chatId}`
}

/** The chats whose name matches `query` by word starts, best first: each typed word starts a name
 *  word. A run-together query (`rj` for "Routine Jobs") finds no chat, as it would list too many.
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
  const typedWords = query.match(WORD)?.length ?? 1
  // Chats have no detail line, so only name matches come back. A run-together match has more hits
  // than typed words.
  return rankNativeChatRoomMembers(members, query)
    .matches.filter((match) => match.nameHits.length <= typedWords)
    .slice(0, CHAT_NAME_MATCH_LIMIT)
    .flatMap((match) => {
      const named = byValue.get(match.value)
      return named ? [{ ...named, value: match.value, hits: match.nameHits }] : []
    })
}

/** A finished pickable name plus a space is message text; an unfinished one (`@eng `) still needs
 *  the list. */
function nameFinished(
  members: Parameters<typeof nativeChatRoomNameMatches>[0],
  query: string
): boolean {
  const raw = fold(query.trim()).text
  return (
    /\s$/.test(query) &&
    members.some((member) => !member.unavailable && fold(member.name).text === raw)
  )
}

/** Whether an `@` query with a space stays open: a pickable bot name or a bot's chat name still
 *  matches it. A finished bot or chat name plus a space is message text, even when a longer chat
 *  name starts with it. */
export function nativeChatMentionKeepsQuery<Chat extends { id: string; title: string }>(
  bots: Parameters<typeof nativeChatRoomNameMatches>[0],
  chats: readonly NativeChatNamedChat<Chat>[],
  query: string
): boolean {
  if (nativeChatRoomNameMatches(bots, query)) {
    return true
  }
  const titles = chats.map(({ chat }) => ({ name: chat.title }))
  if (nameFinished(bots, query) || nameFinished(titles, query)) {
    return false
  }
  return nativeChatChatNameMatches(chats, query).length > 0
}

/** Whether the caret ends an `@` word (up to 64 characters, spaces included) on its line, whether or
 *  not a name matches it yet. */
export function nativeChatTypesMention(draft: string, caret: number): boolean {
  const line = draft.slice(draft.lastIndexOf('\n', caret - 1) + 1, caret)
  return /(?:^|\s)@[^\s@][^@]{0,63}$/.test(line)
}
