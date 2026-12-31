import { useCallback, useEffect, useRef, useState } from 'react'
import {
  isLeftwardSwipe,
  SIDEBAR_SWIPE_EVENT,
  SIDEBAR_SWIPE_OWNER_ATTRIBUTE,
  type SidebarSwipeDetail
} from '../../terminal/document/surface-input/sidebar-swipe-handoff'
import type { SidebarPageDrag } from './sidebar-page-drag'

// The release speed is read over the last stretch of the drag, not its whole length.
const VELOCITY_WINDOW_MS = 100

function isTextEntry(element: Element): boolean {
  return (
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    element instanceof HTMLSelectElement ||
    (element instanceof HTMLElement && element.isContentEditable)
  )
}

// Fast DOM-only check on touchstart (no layout reads): text fields and swipe-owning surfaces keep their drags.
function isOwnedOrTextEntry(target: Element, root: HTMLElement): boolean {
  for (let node: Element | null = target; node && node !== root; node = node.parentElement) {
    if (isTextEntry(node) || node.hasAttribute(SIDEBAR_SWIPE_OWNER_ATTRIBUTE)) {
      return true
    }
  }
  return false
}

// Deferred until claim so taps and vertical scrolls trigger zero synchronous layout reads.
export function hasHorizontalScrollableAncestor(target: Element, root: HTMLElement): boolean {
  if (!target.isConnected) {
    return false
  }
  for (let node: Element | null = target; node && node !== root; node = node.parentElement) {
    if (node.scrollWidth > node.clientWidth + 1) {
      const overflowX = getComputedStyle(node).overflowX
      if (overflowX === 'auto' || overflowX === 'scroll') {
        return true
      }
    }
  }
  return false
}

export const selecting = () => {
  const selection = window.getSelection()
  return selection !== null && !selection.isCollapsed
}

function findTouch(touches: TouchList, id: number | null): Touch | null {
  if (id === null) {
    return null
  }
  for (let i = 0; i < touches.length; i += 1) {
    const touch = touches[i]
    if (touch && touch.identifier === id) {
      return touch
    }
  }
  return null
}

/** One swipe at a time: where it began, whether it's claimed, and its recent path for the release speed. */
function createSwipeTracker(drag: () => SidebarPageDrag | null, canClaim: () => boolean) {
  let start: { x: number; y: number } | null = null
  let claimX = 0
  let claimed = false
  let samples: { x: number; at: number }[] = []

  const recordSample = (x: number, at: number) => {
    samples.push({ x, at })
    let drop = 0
    while (drop < samples.length - 1 && at - samples[drop].at > VELOCITY_WINDOW_MS) {
      drop += 1
    }
    if (drop > 0) {
      samples.splice(0, drop)
    }
  }

  return {
    begin(x: number, y: number, at: number) {
      start = { x, y }
      claimX = x
      claimed = false
      samples = [{ x, at }]
    },
    tracking: () => start !== null,
    /** Returns true when the swipe owns this move (the caller stops the page scrolling). */
    move(x: number, y: number, at: number, cancelable: boolean): boolean {
      if (!start) {
        return false
      }
      if (!claimed) {
        if (!cancelable) {
          start = null
          return false
        }
        const leftward = isLeftwardSwipe(x - start.x, y - start.y)
        if (leftward === null) {
          recordSample(x, at)
          return false
        }
        // Rightward, vertical, horizontally scrollable, or selecting: not ours for the rest of this touch.
        if (!leftward || !canClaim()) {
          start = null
          return false
        }
        claimed = true
        // Anchor drag displacement to the claim point so takeover produces zero slop jump.
        claimX = x
        drag()?.begin()
      }
      recordSample(x, at)
      drag()?.follow(x - claimX)
      return true
    },
    finish(success: boolean, at?: number) {
      if (claimed) {
        const first = samples[0]
        const last = samples.at(-1)
        const stale = at !== undefined && last !== undefined && at - last.at > VELOCITY_WINDOW_MS
        const elapsed = first && last ? last.at - first.at : 0
        const velocity =
          !stale && first && last && elapsed > 0 ? ((last.x - first.x) / elapsed) * 1000 : 0
        drag()?.end(velocity, success)
      }
      start = null
      claimed = false
      samples.length = 0
    }
  }
}

/**
 * A leftward swipe across the page's content (a chat's transcript, a note) opens the tabs sidebar,
 * tracking the finger 1:1 through the same phases as the top bar's drag. It decides only after
 * the slop of mostly sideways travel, so vertical scrolling never waits on it, and it leaves
 * drags that start in a text field, in something that scrolls sideways, or over a selection alone.
 * A terminal decides its own touches and hands a swipe over as SIDEBAR_SWIPE_EVENT phases.
 */
export function useSidebarContentSwipe(
  drag: SidebarPageDrag | null,
  enabled: boolean
): (node: unknown) => void {
  const latest = useRef(drag)
  useEffect(() => {
    latest.current = drag
  })
  const [node, setNode] = useState<HTMLElement | null>(null)
  const live = enabled && drag !== null
  useEffect(() => {
    if (!node || !live) {
      return
    }
    let touchTarget: Element | null = null
    const swipe = createSwipeTracker(
      () => latest.current,
      () => {
        if (touchTarget === null) {
          return true
        }
        return !selecting() && !hasHorizontalScrollableAncestor(touchTarget, node)
      }
    )
    let touchId: number | null = null
    const onStart = (event: TouchEvent) => {
      swipe.finish(false, event.timeStamp)
      touchId = null
      touchTarget = null
      const touch = event.touches[0]
      const target = event.target instanceof Element ? event.target : null
      if (event.touches.length !== 1 || !touch || !target) {
        return
      }
      if (isOwnedOrTextEntry(target, node) || selecting()) {
        return
      }
      touchId = touch.identifier
      touchTarget = target
      swipe.begin(touch.clientX, touch.clientY, event.timeStamp)
    }
    const onMove = (event: TouchEvent) => {
      const touch = findTouch(event.touches, touchId)
      if (touch && swipe.move(touch.clientX, touch.clientY, event.timeStamp, event.cancelable)) {
        event.preventDefault()
      }
    }
    const onEnd = (event: TouchEvent) => {
      if (touchId === null || findTouch(event.touches, touchId) !== null) {
        return
      }
      touchId = null
      touchTarget = null
      swipe.finish(true, event.timeStamp)
    }
    const onCancel = (event: TouchEvent) => {
      if (touchId === null) {
        return
      }
      touchId = null
      touchTarget = null
      swipe.finish(false, event.timeStamp)
    }
    // The terminal already decided its swipe is leftward and sideways; each move is the page's.
    const onHandoff = (event: Event) => {
      if (!(event instanceof CustomEvent)) {
        return
      }
      // The terminal document is this event's only sender (sidebar-swipe-handoff.ts).
      const detail: SidebarSwipeDetail = event.detail
      if (detail.phase === 'start') {
        touchId = null
        touchTarget = null
        swipe.begin(detail.x, detail.y, detail.at)
      } else if (detail.phase === 'move') {
        swipe.move(detail.x, detail.y, detail.at, true)
      } else {
        swipe.finish(detail.phase === 'end')
      }
    }
    node.addEventListener('touchstart', onStart, { passive: true })
    // Not passive: a claimed swipe stops the page scrolling under it.
    node.addEventListener('touchmove', onMove, { passive: false })
    node.addEventListener('touchend', onEnd, { passive: true })
    node.addEventListener('touchcancel', onCancel, { passive: true })
    node.addEventListener(SIDEBAR_SWIPE_EVENT, onHandoff)
    return () => {
      swipe.finish(false)
      node.removeEventListener('touchstart', onStart)
      node.removeEventListener('touchmove', onMove)
      node.removeEventListener('touchend', onEnd)
      node.removeEventListener('touchcancel', onCancel)
      node.removeEventListener(SIDEBAR_SWIPE_EVENT, onHandoff)
    }
  }, [node, live])
  return useCallback((next: unknown) => setNode(next instanceof HTMLElement ? next : null), [])
}
