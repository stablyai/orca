import { nativeChatFindHits, useNativeChatFindQuery } from './native-chat-find-query'

/** Where Find's text is in a command's row: its words, which then show uncut, or only the command,
 *  which then opens. */
export function useNativeChatCommandFind(
  command: string | null,
  words: string | null
): 'words' | 'command' | null {
  const query = useNativeChatFindQuery()
  if (command === null || query === '') {
    return null
  }
  if (words !== null && nativeChatFindHits(words, query)) {
    return 'words'
  }
  return nativeChatFindHits(command, query) ? 'command' : null
}
