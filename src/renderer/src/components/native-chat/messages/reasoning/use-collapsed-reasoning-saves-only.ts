import { useEffect, useRef } from 'react'
import { documentRowCollapsed } from '../../session/structured/read/document-viewer-visibility'

/** While the live thought is collapsed its chat takes saves only, not every live text window. Only
 *  the live line asks: it discloses a thought only when nothing newer is drawn. */
export function useCollapsedReasoningSavesOnly(
  sessionId: string | undefined,
  rowKey: string | undefined,
  collapsed: boolean
): void {
  const release = useRef<(() => void) | null>(null)
  // The next thought is counted before the last is released, so the chat's interest never flips.
  useEffect(() => {
    const next =
      collapsed && sessionId !== undefined && rowKey !== undefined
        ? documentRowCollapsed(sessionId, rowKey)
        : null
    release.current?.()
    release.current = next
  }, [collapsed, sessionId, rowKey])
  useEffect(
    () => () => {
      release.current?.()
      release.current = null
    },
    []
  )
}
