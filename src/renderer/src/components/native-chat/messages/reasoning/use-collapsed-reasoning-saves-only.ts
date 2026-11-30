import { useEffect } from 'react'
import { documentRowCollapsed } from '../../session/structured/read/document-viewer-visibility'

/** While a streaming thought is collapsed its chat takes saves only, not every live text window. */
export function useCollapsedReasoningSavesOnly(
  sessionId: string | undefined,
  rowKey: string | undefined,
  collapsedStreaming: boolean
): void {
  useEffect(
    () =>
      collapsedStreaming && sessionId !== undefined && rowKey !== undefined
        ? documentRowCollapsed(sessionId, rowKey)
        : undefined,
    [collapsedStreaming, sessionId, rowKey]
  )
}
