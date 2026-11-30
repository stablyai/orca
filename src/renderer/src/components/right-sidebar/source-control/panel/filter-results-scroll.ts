import { useLayoutEffect, useRef, type RefObject } from 'react'

/** Scroll offset at which the sticky header just sticks, read from the first element after it. */
function headerStickTop(header: HTMLElement): number | null {
  const next = header.nextElementSibling
  return next instanceof HTMLElement ? next.offsetTop - header.offsetHeight : null
}

/**
 * Sizes the spacer so the scroll range ends exactly where the header sticks: a shrinking result
 * list cannot clamp scrollTop and move the header's input, and results cannot scroll away under it.
 */
function fitSpacer(header: HTMLElement, spacer: HTMLElement, scroller: HTMLElement): number | null {
  const stickTop = headerStickTop(header)
  if (stickTop === null) {
    return null
  }
  // scrollHeight never drops below the viewport, so measure content up to the spacer (the last child).
  const paddingBottom = Number.parseFloat(getComputedStyle(scroller).paddingBottom) || 0
  const height = stickTop + scroller.clientHeight - spacer.offsetTop - paddingBottom
  spacer.style.height = `${Math.max(0, height)}px`
  return stickTop
}

/**
 * While a filter is open or active under the sticky file-list header, keeps the header (and its
 * input) still as results change, and starts new results right under it. Returns the spacer ref.
 */
export function useStickyFilterScroll(
  header: RefObject<HTMLElement | null>,
  scroller: HTMLElement | null,
  normalizedFilter: string,
  active: boolean
): RefObject<HTMLDivElement | null> {
  const spacer = useRef<HTMLDivElement>(null)
  const lastFilter = useRef(normalizedFilter)
  // Read before a result change: the browser clamps scrollTop as soon as the list shrinks.
  const lastScrollTop = useRef(0)
  const lastStickTop = useRef<number | null>(null)

  // No deps: results, feedback and collapsed sections all change the list height between renders.
  useLayoutEffect(() => {
    const filterChanged = lastFilter.current !== normalizedFilter
    lastFilter.current = normalizedFilter
    const headerNode = header.current
    const spacerNode = spacer.current
    if (!active || !headerNode || !spacerNode || !scroller) {
      lastStickTop.current = null
      lastScrollTop.current = 0
      return
    }
    const previousScrollTop = lastScrollTop.current
    const wasStuck = lastStickTop.current !== null && previousScrollTop >= lastStickTop.current
    const beforeFit = scroller.scrollTop
    // A shrinking list can clamp the position before the spacer grows to make room again.
    const wasClamped =
      beforeFit < previousScrollTop &&
      Math.abs(scroller.scrollHeight - scroller.clientHeight - beforeFit) < 1
    const stickTop = fitSpacer(headerNode, spacerNode, scroller)
    let scrollTop = scroller.scrollTop
    if (stickTop !== null) {
      let target = scrollTop
      if (filterChanged && (wasStuck || scrollTop > stickTop)) {
        target = stickTop
      } else if (wasClamped && scrollTop < stickTop) {
        target = Math.min(previousScrollTop, stickTop)
      }
      if (target !== scrollTop) {
        scroller.scrollTo({ top: target })
        scrollTop = scroller.scrollTop
      }
    }
    lastStickTop.current = stickTop
    lastScrollTop.current = scrollTop
  })

  useLayoutEffect(() => {
    if (!active || !scroller) {
      return
    }
    const onScroll = (): void => {
      lastScrollTop.current = scroller.scrollTop
    }
    const observer = new ResizeObserver(() => {
      if (header.current && spacer.current) {
        lastStickTop.current = fitSpacer(header.current, spacer.current, scroller)
      }
    })
    observer.observe(scroller)
    scroller.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      observer.disconnect()
      scroller.removeEventListener('scroll', onScroll)
    }
  }, [header, scroller, active])

  return spacer
}
