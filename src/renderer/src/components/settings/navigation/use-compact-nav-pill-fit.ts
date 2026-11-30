import { useLayoutEffect, type RefObject } from 'react'

const WRAPPED = 'data-pill-wrapped'

/** Marks every pill that sits below its row's label line, after clearing earlier marks. */
function markWrappedPills(list: HTMLElement): void {
  const pills = [...list.querySelectorAll<HTMLElement>('[data-nav-pill]')]
  for (const pill of pills) {
    pill.removeAttribute(WRAPPED)
  }
  // Read every rect before writing any mark, so one layout serves the whole list.
  const wrapped = pills.filter((pill) => {
    const label = pill.parentElement?.querySelector('[data-nav-label]')
    return label
      ? pill.getBoundingClientRect().top >= label.getBoundingClientRect().bottom - 0.5
      : false
  })
  for (const pill of wrapped) {
    pill.setAttribute(WRAPPED, '')
  }
}

/**
 * In the compact drawer a pill that doesn't fit beside its label is hidden whole (kept for screen readers)
 * instead of wrapping below it. CSS can't tell that a flex item wrapped, so this measures once on entry
 * and again whenever the list's size changes; ResizeObserver runs after layout and before paint.
 */
export function useCompactNavPillFit(
  listRef: RefObject<HTMLElement | null>,
  compact: boolean,
  rowsKey: string
): void {
  useLayoutEffect(() => {
    const list = listRef.current
    if (!compact || !list) {
      return
    }
    markWrappedPills(list)
    const observer = new ResizeObserver(() => markWrappedPills(list))
    observer.observe(list)
    return () => {
      observer.disconnect()
      for (const pill of list.querySelectorAll(`[${WRAPPED}]`)) {
        pill.removeAttribute(WRAPPED)
      }
    }
  }, [listRef, compact, rowsKey])
}
