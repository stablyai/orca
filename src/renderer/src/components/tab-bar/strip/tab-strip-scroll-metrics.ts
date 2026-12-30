export type TabStripOverflowState = {
  hasOverflow: boolean
  canScrollStart: boolean
  canScrollEnd: boolean
}

export const EMPTY_TAB_STRIP_OVERFLOW_STATE: TabStripOverflowState = {
  hasOverflow: false,
  canScrollStart: false,
  canScrollEnd: false
}

/** A mouse wheel only scrolls vertically; turn it sideways on a horizontal strip. */
export function scrollStripSidewaysOnWheel(el: HTMLElement, event: WheelEvent): boolean {
  if (event.ctrlKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) {
    return false
  }
  event.preventDefault()
  el.scrollLeft += event.deltaY
  return true
}

/** Vertical wheel scrolls the segments sideways, as the tab strip does; React's onWheel is passive. */
export function attachSidewaysWheel(el: HTMLDivElement | null): (() => void) | undefined {
  if (!el) {
    return undefined
  }
  const onWheel = (event: WheelEvent): void => {
    scrollStripSidewaysOnWheel(el, event)
  }
  el.addEventListener('wheel', onWheel, { passive: false })
  return () => el.removeEventListener('wheel', onWheel)
}

export type TabStripThumbLayout = {
  widthPx: number
  leftPx: number
}

type TabStripScrollBox = Pick<HTMLElement, 'scrollWidth' | 'clientWidth' | 'scrollLeft'>

export const TAB_STRIP_THUMB_MIN_WIDTH_PX = 18

const OVERFLOW_EPSILON_PX = 1

export function computeTabStripOverflowState(el: TabStripScrollBox): TabStripOverflowState {
  const maxScrollLeft = Math.max(0, el.scrollWidth - el.clientWidth)
  const hasOverflow = maxScrollLeft > OVERFLOW_EPSILON_PX

  return {
    hasOverflow,
    canScrollStart: hasOverflow && el.scrollLeft > OVERFLOW_EPSILON_PX,
    canScrollEnd: hasOverflow && el.scrollLeft < maxScrollLeft - OVERFLOW_EPSILON_PX
  }
}

export function computeTabStripThumbLayout(
  trackWidthPx: number,
  el: TabStripScrollBox
): TabStripThumbLayout {
  if (trackWidthPx <= 0) {
    return { widthPx: 0, leftPx: 0 }
  }

  const maxScrollLeft = Math.max(0, el.scrollWidth - el.clientWidth)
  const sizeFraction = el.scrollWidth > 0 ? Math.min(1, el.clientWidth / el.scrollWidth) : 1
  const offsetFraction = maxScrollLeft > OVERFLOW_EPSILON_PX ? el.scrollLeft / maxScrollLeft : 0
  const widthPx = Math.min(
    trackWidthPx,
    Math.max(TAB_STRIP_THUMB_MIN_WIDTH_PX, sizeFraction * trackWidthPx)
  )
  const maxLeftPx = Math.max(0, trackWidthPx - widthPx)

  return {
    widthPx,
    leftPx: offsetFraction * maxLeftPx
  }
}

export function getTabStripScrollMaskClassName(metrics: TabStripOverflowState): string {
  if (!metrics.hasOverflow) {
    return ''
  }

  const classes: string[] = []
  if (metrics.canScrollStart) {
    classes.push('terminal-tab-strip--fade-start')
  }
  if (metrics.canScrollEnd) {
    classes.push('terminal-tab-strip--fade-end')
  }
  return classes.join(' ')
}

export function sameTabStripOverflowState(
  left: TabStripOverflowState,
  right: TabStripOverflowState
): boolean {
  return (
    left.hasOverflow === right.hasOverflow &&
    left.canScrollStart === right.canScrollStart &&
    left.canScrollEnd === right.canScrollEnd
  )
}
