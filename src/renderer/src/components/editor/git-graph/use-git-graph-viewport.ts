import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'

export const GIT_GRAPH_ROW_HEIGHT = 24
// The sticky column header is the scroller's first child: it covers the top of the viewport, and
// rows start below it in flow, so scrollTop still maps to the first row the header leaves visible.
export const GIT_GRAPH_HEADER_HEIGHT = 28
const OVERSCAN = 12

function visibleRange(top: number, height: number) {
  return {
    first: Math.floor(top / GIT_GRAPH_ROW_HEIGHT),
    last: height > 0 ? Math.ceil((top + height) / GIT_GRAPH_ROW_HEIGHT) - 1 : -1
  }
}

export function useGitGraphViewport(
  count: number,
  getInitialOffset: () => number,
  onOffsetChange: (offset: number) => void
) {
  const scroll = useRef<HTMLDivElement>(null)
  const [range, setRange] = useState(() => visibleRange(getInitialOffset(), 0))
  const measured = useRef(range)
  const readRange = useCallback(() => {
    const element = scroll.current
    if (!element) {
      return
    }
    const next = visibleRange(element.scrollTop, element.clientHeight - GIT_GRAPH_HEADER_HEIGHT)
    if (measured.current.first === next.first && measured.current.last === next.last) {
      return
    }
    measured.current = next
    return next
  }, [scroll])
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
      const rowsHeight = element.clientHeight - GIT_GRAPH_HEADER_HEIGHT
      const max = Math.max(0, element.scrollHeight - element.clientHeight)
      if (end >= element.scrollTop + rowsHeight) {
        element.scrollTop = index === count - 1 ? max : Math.min(max, end - rowsHeight)
      } else if (start <= element.scrollTop) {
        element.scrollTop = start
      }
      onOffsetChange(element.scrollTop)
      measure()
    },
    [count, onOffsetChange, measure]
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
