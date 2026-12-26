import { useEffect, useMemo } from 'react'
import type { NativeChatBotChatPicker } from '../../native-chat-mention-chats'
import { nativeChatChatNameMatches } from './native-chat-mention-chat-search'

/** The bot chats an `@` query names. Chat names are read while an `@` word is typed, so its spaced
 *  query can match one once they load. */
export function useNativeChatChatNameMatches({
  picker,
  query,
  typing
}: {
  picker: NativeChatBotChatPicker | null | undefined
  query: string | null
  typing: boolean
}) {
  const search = picker?.search
  const finds = typing || query !== null
  useEffect(() => {
    if (!search || !finds) {
      return
    }
    search(true)
    return () => search(false)
  }, [search, finds])
  const named = picker?.named
  return useMemo(
    () => (query?.trim() && named ? nativeChatChatNameMatches(named, query) : []),
    [query, named]
  )
}
