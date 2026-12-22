import { truncateToolDetail } from '../../../../../../shared/native-chat/tools/native-chat-tool-summary'
import { nativeChatFindHits, useNativeChatFindQuery } from './native-chat-find-query'

/** What a command's row shows uncut because Find's text is in it: the row's own words, else the
 *  command they stand for; null when the row stays as it is. */
export function useNativeChatCommandFind(
  words: string | null,
  command: string | null
): string | null {
  const query = useNativeChatFindQuery()
  if (query === '' || command === null) {
    return null
  }
  return (
    [words, truncateToolDetail(command)].find(
      (text) => text !== null && nativeChatFindHits(text, query)
    ) ?? null
  )
}
