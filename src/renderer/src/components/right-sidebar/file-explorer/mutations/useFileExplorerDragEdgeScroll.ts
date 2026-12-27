import type { RefObject } from 'react'
import { useCallback, useRef } from 'react'

// Widen native drag auto-scroll's thin edge zone so users need not hug the scrollbar.
const DRAG_EDGE_ZONE_PX = 48

function getDragEdgeScrollTarget({
  scrollTop,
  scrollHeight,
  clientHeight,
  localY
}: {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
  localY: number
}): number | null {
  let delta = 0
  if (localY < DRAG_EDGE_ZONE_PX) {
    const strength = (DRAG_EDGE_ZONE_PX - localY) / DRAG_EDGE_ZONE_PX
    delta = -(1.25 + strength * 9)
  } else if (localY > clientHeight - DRAG_EDGE_ZONE_PX) {
    const strength = (localY - (clientHeight - DRAG_EDGE_ZONE_PX)) / DRAG_EDGE_ZONE_PX
    delta = 1.25 + strength * 9
  }

  if (delta === 0) {
    return null
  }

  const maxScroll = Math.max(0, scrollHeight - clientHeight)
  const nextScrollTop = Math.max(0, Math.min(maxScroll, scrollTop + delta))
  return nextScrollTop === scrollTop ? null : nextScrollTop
}

type UseFileExplorerDragEdgeScrollResult = {
  startDragEdgeScroll: (clientY: number) => void
  stopDragEdgeScroll: () => void
}

export function useFileExplorerDragEdgeScroll(
  scrollRef: RefObject<HTMLDivElement | null>
): UseFileExplorerDragEdgeScrollResult {
  const lastDragClientYRef = useRef<number | null>(null)
  const edgeScrollRafRef = useRef<number | null>(null)

  const stopDragEdgeScroll = useCallback(() => {
    lastDragClientYRef.current = null
    if (edgeScrollRafRef.current !== null) {
      cancelAnimationFrame(edgeScrollRafRef.current)
      edgeScrollRafRef.current = null
    }
  }, [])

  // Use rAF deltas to avoid choppy scrolling from irregular dragover events.
  const tickDragEdgeScroll = useCallback(() => {
    edgeScrollRafRef.current = null
    const viewport = scrollRef.current
    const clientY = lastDragClientYRef.current
    if (!viewport || clientY == null) {
      return
    }
    const rect = viewport.getBoundingClientRect()
    const y = clientY - rect.top

    const nextScrollTop = getDragEdgeScrollTarget({
      scrollTop: viewport.scrollTop,
      scrollHeight: viewport.scrollHeight,
      clientHeight: viewport.clientHeight,
      localY: y
    })

    if (nextScrollTop !== null) {
      viewport.scrollTop = nextScrollTop
      edgeScrollRafRef.current = requestAnimationFrame(tickDragEdgeScroll)
    }
  }, [scrollRef])

  const startDragEdgeScroll = useCallback(
    (clientY: number) => {
      lastDragClientYRef.current = clientY
      if (edgeScrollRafRef.current === null) {
        edgeScrollRafRef.current = requestAnimationFrame(tickDragEdgeScroll)
      }
    },
    [tickDragEdgeScroll]
  )

  return { startDragEdgeScroll, stopDragEdgeScroll }
}
