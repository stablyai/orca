import { type RefObject, useEffect } from 'react'
import type { ScrollViewInstance } from 'react-native'
import { TOP_SCROLL_EPSILON } from './bottom-drawer-constants'

// Below WebKit's pan start and Chromium's touch slop, so a claim lands first, above a tap's drift.
const DECIDE_SLOP_PX = 4

export function scrollableNode(target: unknown): HTMLElement | null {
  if (target instanceof HTMLElement) {
    return target
  }
  if (
    target !== null &&
    typeof target === 'object' &&
    'getScrollableNode' in target &&
    typeof target.getScrollableNode === 'function'
  ) {
    const node: unknown = target.getScrollableNode()
    return node instanceof HTMLElement ? node : null
  }
  return null
}

function findTouch(touches: TouchList, id: number | null): Touch | null {
  for (const touch of Array.from(touches)) {
    if (touch.identifier === id) {
      return touch
    }
  }
  return null
}

/** True when a scroller inside the sheet's content, under the finger, can still move that way. */
function nestedScrollerMoves(from: EventTarget | null, root: HTMLElement, down: boolean): boolean {
  for (let el = from instanceof Element ? from : null; el && el !== root; el = el.parentElement) {
    if (!(el instanceof HTMLElement)) {
      continue
    }
    const room = down ? el.scrollTop : el.scrollHeight - el.clientHeight - el.scrollTop
    if (room > TOP_SCROLL_EPSILON && /auto|scroll/.test(getComputedStyle(el).overflowY)) {
      return true
    }
  }
  return false
}

/** The browser's own pan cancels the pointers the sheet's drag reads, so hold it back for a touch the content cannot scroll. */
export function useSheetContentPullDown(
  scrollRef: RefObject<ScrollViewInstance | null>,
  enabled: boolean
): void {
  useEffect(() => {
    const node = enabled ? scrollableNode(scrollRef.current) : null
    if (node === null) {
      return
    }
    let touchId: number | null = null
    let target: EventTarget | null = null
    let startX = 0
    let startY = 0
    let owner: 'sheet' | 'scroll' | null = null
    const onStart = (event: TouchEvent) => {
      const touch = event.touches.length === 1 ? event.touches[0] : undefined
      touchId = touch?.identifier ?? null
      target = event.target
      startX = touch?.clientX ?? 0
      startY = touch?.clientY ?? 0
      // A second finger is a pinch or a scroll, never a sheet drag.
      owner = touch === undefined ? 'scroll' : null
    }
    const onMove = (event: TouchEvent) => {
      // A second finger that landed outside the scroller never reached onStart.
      if (event.touches.length !== 1) {
        owner = 'scroll'
      }
      const touch = owner === 'scroll' ? null : findTouch(event.touches, touchId)
      if (touch === null) {
        return
      }
      const dx = touch.clientX - startX
      const dy = touch.clientY - startY
      if (owner === null && Math.max(Math.abs(dx), Math.abs(dy)) > DECIDE_SLOP_PX) {
        const atTop = node.scrollTop <= TOP_SCROLL_EPSILON
        const scrolls = node.scrollHeight - node.clientHeight > TOP_SCROLL_EPSILON
        const sheetPull =
          atTop &&
          Math.abs(dy) >= Math.abs(dx) &&
          (dy > 0 || !scrolls) &&
          !nestedScrollerMoves(target, node, dy > 0)
        owner = sheetPull ? 'sheet' : 'scroll'
      }
      if (owner === 'sheet' && event.cancelable) {
        event.preventDefault()
      }
    }
    // Non-passive only at the top, where a pull can be the sheet's: elsewhere a scroll must not wait on the page.
    let blocking: boolean | null = null
    const syncBlocking = () => {
      const atTop = node.scrollTop <= TOP_SCROLL_EPSILON
      if (atTop !== blocking) {
        blocking = atTop
        node.removeEventListener('touchmove', onMove)
        node.addEventListener('touchmove', onMove, { passive: !atTop })
      }
    }
    node.addEventListener('touchstart', onStart, { passive: true })
    node.addEventListener('scroll', syncBlocking, { passive: true })
    syncBlocking()
    return () => {
      node.removeEventListener('touchstart', onStart)
      node.removeEventListener('scroll', syncBlocking)
      node.removeEventListener('touchmove', onMove)
    }
  }, [enabled, scrollRef])
}
