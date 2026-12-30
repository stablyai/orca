import { motionSafeScrollBehavior } from '@/hooks/theme/usePrefersReducedMotion'
import { TAB_STRIP_INSET_PX } from './tab-strip-pill-metrics'

const TAB_STRIP_SCROLL_FRACTION = 0.75
const TAB_STRIP_MIN_SCROLL_STEP_PX = 120

export function scrollTabStripByStep(
  el: HTMLElement,
  direction: 'start' | 'end',
  behavior: ScrollBehavior = 'smooth'
): void {
  el.scrollBy({
    left:
      direction === 'start'
        ? -Math.max(TAB_STRIP_MIN_SCROLL_STEP_PX, el.clientWidth * TAB_STRIP_SCROLL_FRACTION)
        : Math.max(TAB_STRIP_MIN_SCROLL_STEP_PX, el.clientWidth * TAB_STRIP_SCROLL_FRACTION),
    behavior: motionSafeScrollBehavior(behavior)
  })
}

/** The end of the strip, or the last tab's left edge when that tab alone is wider than the view. */
export function getTabStripEndScrollLeft(el: HTMLElement): number {
  let last = el.lastElementChild
  // A windowed strip can end in a spacer; its unmounted tabs share the mounted tabs' overflow width.
  while (last && !last.matches('[data-tab-strip-slot]')) {
    last = last.previousElementSibling
  }
  const lastWidth = last?.getBoundingClientRect().width ?? 0
  const visibleWidth = Math.max(el.clientWidth, lastWidth + 2 * TAB_STRIP_INSET_PX)
  return Math.max(0, el.scrollWidth - visibleWidth)
}

export function isTabStripScrolledToEnd(el: HTMLElement): boolean {
  return el.scrollLeft >= getTabStripEndScrollLeft(el) - 2
}
