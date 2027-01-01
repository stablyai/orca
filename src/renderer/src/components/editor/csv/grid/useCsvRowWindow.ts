import { useState, type RefObject } from 'react'
import { observeElementRect } from '@tanstack/react-virtual'
import {
  type EditorTabViewStateOwner,
  EditorViewStateCache,
  setWithLRU
} from '@/lib/editor/view-state/editor-view-state-cache'

export const CSV_ROW_HEIGHT = 28
// Keep the scroll surface below Chromium's layout extent limit.
export const SCROLL_WINDOW_ROWS = 500_000
const csvScrollCache = new EditorViewStateCache<{
  top: number
  left: number
  windowStart: number
}>()

// A grid mounted in a hidden tab cannot scroll until it has a size.
function observeRectRestoringScroll(saved: {
  top: number
  left: number
}): typeof observeElementRect {
  // React can observe again after a suspend, when the user may have scrolled on.
  const restored = new WeakSet<object>()
  return (instance, report) =>
    observeElementRect(instance, (rect) => {
      const element = instance.scrollElement
      if (!restored.has(instance) && element && rect.height > 0) {
        restored.add(instance)
        element.scrollTo({ top: saved.top, left: saved.left })
        // A scroll clamped to where the element already is fires no event.
        instance.scrollOffset = instance.options.horizontal ? element.scrollLeft : element.scrollTop
      }
      report(rect)
    })
}

/** Which rows the grid can scroll to, and the scroll position kept for when its tab comes back. */
export function useCsvRowWindow({
  rowCount,
  scrollRef,
  scrollCacheKey,
  viewStateOwner
}: {
  rowCount: number
  scrollRef: RefObject<HTMLDivElement | null>
  scrollCacheKey?: string
  viewStateOwner?: EditorTabViewStateOwner
}) {
  const [savedScroll] = useState(() => scrollCacheKey && csvScrollCache.get(scrollCacheKey))
  const [observeRect] = useState(() =>
    savedScroll ? observeRectRestoringScroll(savedScroll) : observeElementRect
  )
  const [requestedWindowStart, setWindowStart] = useState(savedScroll ? savedScroll.windowStart : 0)
  const windowStart = Math.min(
    requestedWindowStart,
    Math.floor(Math.max(0, rowCount - 1) / SCROLL_WINDOW_ROWS) * SCROLL_WINDOW_ROWS
  )
  const saveScroll = (element: HTMLDivElement, start: number): void => {
    if (scrollCacheKey) {
      const { scrollTop: top, scrollLeft: left } = element
      const scroll = { top, left, windowStart: start }
      setWithLRU(csvScrollCache, scrollCacheKey, scroll, undefined, viewStateOwner)
    }
  }
  const moveWindow = (start: number): void => {
    setWindowStart(start)
    if (scrollRef.current) {
      scrollRef.current.scrollTo({ top: 0 })
      saveScroll(scrollRef.current, start)
    }
  }
  return { savedScroll, observeRect, windowStart, setWindowStart, saveScroll, moveWindow }
}
