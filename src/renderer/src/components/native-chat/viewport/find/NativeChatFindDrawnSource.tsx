import { use, type ReactNode } from 'react'
import {
  NativeChatFindFoldContext,
  NativeChatFindQueryContext,
  nativeChatFindHits
} from './native-chat-find-query'

/** Whether Find's text is in source that a drawing stands in for; null when nothing does. */
export function useNativeChatFindInDrawnSource(source: string | null): boolean {
  if (source === null) {
    return false
  }
  // use() may follow a return, so blocks showing their source skip renders as the search text changes.
  return nativeChatFindHits(source, use(NativeChatFindQueryContext), use(NativeChatFindFoldContext))
}

function DrawnSource({ source, code }: { source: string; code: ReactNode }): ReactNode {
  return useNativeChatFindInDrawnSource(source) ? code : null
}

/** Find counts a diagram's source, so a match in it shows the source under the diagram. */
export const renderNativeChatFindDrawnSource = (source: string, code: ReactNode): ReactNode => (
  <DrawnSource source={source} code={code} />
)
