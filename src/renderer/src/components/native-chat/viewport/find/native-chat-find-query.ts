import { createContext, useContext } from 'react'
import { buildSearchFoldIndex } from '../../../../../../shared/locale-lowercase-index'

/** What the chat's Find bar searches for while it's open; '' when closed. Rows that keep text out of
 *  the DOM while folded read it to open on a match, so find can see and step to that text. */
export const NativeChatFindQueryContext = createContext('')
export const NATIVE_CHAT_FIND_FOLD_ATTRIBUTE = 'data-native-chat-user-message-folded'
export const NATIVE_CHAT_BOT_FIND_UNFOLDED_ATTRIBUTE = 'data-native-chat-bot-find-unfolded'
export const NativeChatBotFindUnfoldedContext = createContext<boolean | undefined>(undefined)

export function useNativeChatFindQuery(): string {
  return useContext(NativeChatFindQueryContext)
}

/** Ignore a blank input without changing the literal spacing of a search. */
export function nativeChatFindQuery(query: string): string {
  return query.trim() ? query : ''
}

/** Case-insensitive, as the Find bar matches. */
export function nativeChatFindHits(text: string, query: string): boolean {
  const search = nativeChatFindQuery(query)
  return (
    search.length > 0 &&
    buildSearchFoldIndex(text, false).text.includes(buildSearchFoldIndex(search, false).text)
  )
}
