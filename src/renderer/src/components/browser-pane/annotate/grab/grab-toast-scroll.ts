import type { BrowserGrabRect } from '#shared/browser/element-grab/browser-grab-types'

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
 * A grab toast is placed from the pick's capture-time geometry. Dismissal is measured against the
 * guest position when the message appeared (not when the element was picked): scrolling while
 * composing a note, then adding it, must not retire the "Added" message at once. After that baseline,
 * a document/inner-container scroll or a moved live rect dismisses the toast so its caret never points
 * at unrelated content.
 */
export function grabToastMovedAway(
  baseline: GrabToastGuestScroll | undefined,
  guest: GrabToastGuestScroll | undefined,
  isFixed: boolean
): boolean {
  if (!baseline || !guest) {
    return false
  }
  // A fixed target stays put on scroll; only its measured rect can move it. Root and inner scroll
  // containers both raise scrolled, which dismisses a target that would otherwise drift detached.
  if (guest.scrolled && !isFixed) {
    return true
  }
  if (baseline.target && guest.target && rectMoved(guest.target, baseline.target)) {
    return true
  }
  if (
    !isFixed &&
    (Math.abs(guest.scrollX - baseline.scrollX) > SCROLL_EPSILON ||
      Math.abs(guest.scrollY - baseline.scrollY) > SCROLL_EPSILON)
  ) {
    return true
  }
  return false
}
