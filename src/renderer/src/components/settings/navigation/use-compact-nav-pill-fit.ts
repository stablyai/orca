import { useLayoutEffect, type RefObject } from 'react'

const WRAPPED = 'data-pill-wrapped'
const ROW = '[data-settings-nav-row]'
const PILL = 'data-nav-pill'

/** Marks every pill that sits below its row's label line, after clearing earlier marks. */
function markWrappedPills(list: HTMLElement): void {
  const pills = [...list.querySelectorAll<HTMLElement>(`[${PILL}]`)]
  // Clear first, so a pill hidden by an earlier mark is measured at its natural place and can show again.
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

/** Observes what decides a pill's fit: each row's width and every non-pill item that shares its line. */
function observeRowParts(list: HTMLElement, observer: ResizeObserver): void {
  observer.disconnect()
  for (const row of list.querySelectorAll<HTMLElement>(ROW)) {
    observer.observe(row)
    for (const child of row.children) {
      // Why not the pill: marking resizes it inside the callback, which would re-trigger the observer.
      if (!child.hasAttribute(PILL)) {
        observer.observe(child)
      }
    }
  }
}

/**
 * In the compact drawer a pill that doesn't fit beside its label is hidden whole (kept for screen readers)
 * instead of wrapping below it. CSS can't tell that a flex item wrapped, so this measures on entry and again
 * whenever fit can change:
 * - a row or a non-pill item in it changes size (list width, the active row's weight, a label's text or font
 *   metrics, a progress readout), via ResizeObserver, which runs after layout and before paint;
 * - an item mounts or unmounts, or text changes (a fork icon resolving, a pill appearing or changing text),
 *   via MutationObserver, whose microtask also runs before paint;
 * - a web font finishes loading.
 * Marks are attributes, which neither observer watches, so measuring never re-triggers itself.
 */
export function useCompactNavPillFit(
  listRef: RefObject<HTMLElement | null>,
  compact: boolean
): void {
  useLayoutEffect(() => {
    const list = listRef.current
    if (!compact || !list) {
      return
    }
    const measure = (): void => markWrappedPills(list)
    const sizes = new ResizeObserver(measure)
    const structure = new MutationObserver(() => {
      observeRowParts(list, sizes)
      measure()
    })
    observeRowParts(list, sizes)
    structure.observe(list, {
      childList: true,
      subtree: true,
      characterData: true
    })
    document.fonts?.addEventListener('loadingdone', measure)
    measure()
    return () => {
      sizes.disconnect()
      structure.disconnect()
      document.fonts?.removeEventListener('loadingdone', measure)
      for (const pill of list.querySelectorAll(`[${WRAPPED}]`)) {
        pill.removeAttribute(WRAPPED)
      }
    }
  }, [listRef, compact])
}
