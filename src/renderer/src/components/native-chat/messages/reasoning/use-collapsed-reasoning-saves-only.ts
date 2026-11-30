import { useEffect } from 'react'
import { documentRowCollapsed } from '../../session/structured/read/document-viewer-visibility'

/** While the live thought is collapsed its chat takes saves only, not every live text window. Only
 *  the live line asks: it discloses a thought only when nothing newer is drawn. */
export function useCollapsedReasoningSavesOnly(
  sessionId: string | undefined,
  rowKey: string | undefined,
  collapsed: boolean
): void {
  useEffect(
    () =>
      collapsed && sessionId !== undefined && rowKey !== undefined
        ? documentRowCollapsed(sessionId, rowKey)
        : undefined,
    [collapsed, sessionId, rowKey]
  )
}
