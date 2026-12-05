import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'

export const GIT_GRAPH_ROW_HEIGHT = 24
const OVERSCAN = 12

function visibleRange(top: number, height: number, headerHeight: number) {
  const viewportHeight = Math.max(0, height - headerHeight)
  return {
    first: Math.floor(top / GIT_GRAPH_ROW_HEIGHT),
    last: viewportHeight > 0 ? Math.ceil((top + viewportHeight) / GIT_GRAPH_ROW_HEIGHT) - 1 : -1
  }
}

export function useGitGraphViewport(
  count: number,
  getInitialOffset: () => number,
  onOffsetChange: (offset: number) => void,
  headerHeight = 0
) {
  const scroll = useRef<HTMLDivElement>(null)
  const [range, setRange] = useState(() => visibleRange(getInitialOffset(), 0, headerHeight))
  const measured = useRef(range)
  const readRange = useCallback(() => {
    const element = scroll.current
    if (!element) {
      return
    }
    const next = visibleRange(element.scrollTop, element.clientHeight, headerHeight)
    if (measured.current.first === next.first && measured.current.last === next.last) {
      return
    }
    measured.current = next
    return next
  }, [headerHeight, scroll])
  const measure = useCallback(() => {
    const next = readRange()
    if (next) {
      setRange(next)
    }
  }, [readRange])
  useLayoutEffect(() => {
    const element = scroll.current
    if (!element) {
      return
    }
    element.scrollTop = getInitialOffset()
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [getInitialOffset, measure])
  useLayoutEffect(measure, [count, measure])

  const onScroll = useCallback(() => {
    if (scroll.current) {
      onOffsetChange(scroll.current.scrollTop)
    }
    const next = readRange()
    if (next) {
      // Scroll events precede paint; commit newly exposed rows in the same frame.
      flushSync(() => setRange(next))
    }
  }, [onOffsetChange, readRange])
  const reveal = useCallback(
    (index: number) => {
      const element = scroll.current
      if (!element) {
        return
      }
      const start = index * GIT_GRAPH_ROW_HEIGHT
      const end = start + GIT_GRAPH_ROW_HEIGHT
      const viewportHeight = Math.max(GIT_GRAPH_ROW_HEIGHT, element.clientHeight - headerHeight)
      const max = Math.max(0, element.scrollHeight - element.clientHeight)
      if (end >= element.scrollTop + viewportHeight) {
        element.scrollTop = index === count - 1 ? max : Math.min(max, end - viewportHeight)
      } else if (start <= element.scrollTop) {
        element.scrollTop = start
      }
      onOffsetChange(element.scrollTop)
      measure()
    },
    [count, headerHeight, onOffsetChange, measure]
  )
  const lastVisible = Math.min(count - 1, range.last)
  const first = Math.max(0, Math.min(count - 1, range.first) - OVERSCAN)
  const last = range.last < 0 ? -1 : Math.min(count - 1, lastVisible + OVERSCAN)
  const items = Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => ({
    index: first + i,
    start: (first + i) * GIT_GRAPH_ROW_HEIGHT
  }))
  return { scroll, items, lastVisible, height: count * GIT_GRAPH_ROW_HEIGHT, onScroll, reveal }
}
