export function getWheelScrollDeltaY(
  event: Pick<WheelEvent, 'deltaMode' | 'deltaY'>,
  pageHeight: number
): number {
  if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) {
    return event.deltaY * 16
  }
  if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) {
    return event.deltaY * pageHeight
  }
  return event.deltaY
}

/** Consume vertical wheel delta if `el` can still scroll that way; return false at boundaries so ancestors can chain. */
export function applyWheelScroll(el: HTMLElement, event: WheelEvent): boolean {
  const maxScrollTop = el.scrollHeight - el.clientHeight
  if (maxScrollTop <= 0) {
    return false
  }
  const nextScrollTop = Math.max(
    0,
    Math.min(maxScrollTop, el.scrollTop + getWheelScrollDeltaY(event, el.clientHeight))
  )
  if (nextScrollTop === el.scrollTop) {
    return false
  }
  event.preventDefault()
  el.scrollTop = nextScrollTop
  return true
}
