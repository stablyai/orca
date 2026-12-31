import type { BrowserGrabPayload, BrowserGrabRect } from '#shared/browser/element-grab/browser-grab-types'

export type GrabToastGuestScroll = {
  scrollX: number
  scrollY: number
  /** True on the report emitted for a scroll event the guest bridge observed (root or inner container). */
  scrolled?: boolean
  target?: BrowserGrabRect
}

const SCROLL_EPSILON = 0.5

function rectMoved(a: BrowserGrabRect, b: BrowserGrabRect): boolean {
  return (
    Math.abs(a.x - b.x) > SCROLL_EPSILON ||
    Math.abs(a.y - b.y) > SCROLL_EPSILON ||
    Math.abs(a.width - b.width) > SCROLL_EPSILON ||
    Math.abs(a.height - b.height) > SCROLL_EPSILON
  )
}

/**
 * A grab toast is placed from the pick's capture-time geometry. Once the guest's document, an inner
 * scroll container, or the pane scroller moved the element, the anchored pill and its caret no longer
 * point at what they describe, so the toast is dismissed instead of floating over unrelated content.
 */
export function grabToastMovedAway(
  payload: BrowserGrabPayload,
  guest: GrabToastGuestScroll | undefined
): boolean {
  if (!guest) {
    return false
  }
  // A fixed target stays put on scroll; only its measured rect can move it. Root and inner scroll
  // containers both raise scrolled, which dismisses a target that would otherwise drift detached.
  if (guest.scrolled && !payload.target.isFixed) {
    return true
  }
  if (guest.target && rectMoved(guest.target, payload.target.rectViewport)) {
    return true
  }
  if (
    !payload.target.isFixed &&
    (Math.abs(guest.scrollX - payload.page.scrollX) > SCROLL_EPSILON ||
      Math.abs(guest.scrollY - payload.page.scrollY) > SCROLL_EPSILON)
  ) {
    return true
  }
  return false
}
