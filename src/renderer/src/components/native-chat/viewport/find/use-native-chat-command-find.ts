import { use } from 'react'
import {
  NativeChatFindQueryContext,
  nativeChatFindExcerpt,
  nativeChatFindHits
} from './native-chat-find-query'

/** What a command's row shows uncut because Find's text is in it: the row's own words, else the
 *  part of the command around the match; null when the row stays as it is. */
export function useNativeChatCommandFind(
  words: string | null,
  command: string | null
): string | null {
  if (command === null) {
    return null
  }
  // use() may follow a return, so rows without a command skip renders as the search text changes.
  const query = use(NativeChatFindQueryContext)
  if (query === '') {
    return null
  }
  return words !== null && nativeChatFindHits(words, query)
    ? words
    : nativeChatFindExcerpt(command, query)
}
