import { useEffect, type RefObject } from 'react'

export const FRONT_TOAST_WIDTH_VAR = '--front-toast-width'

const FRONT_TOAST_SELECTOR = '[data-sonner-toast][data-front="true"]'

/** Keeps FRONT_TOAST_WIDTH_VAR on the wrapper equal to the front toast's width; returns the teardown. */
function watchFrontToastWidth(wrapper: HTMLElement): () => void {
  let front: Element | null = null
  // Why a ResizeObserver: it reports after layout and before paint, so the folded toasts never
  // paint at a stale width when the front toast's copy changes in place.
  const resizes = new ResizeObserver((entries) => {
    const entry = entries.findLast((candidate) => candidate.target === front)
    const width = entry?.borderBoxSize[0]?.inlineSize
    if (width !== undefined) {
      wrapper.style.setProperty(FRONT_TOAST_WIDTH_VAR, `${width}px`)
    }
  })
  const syncFront = (): void => {
    const next = wrapper.querySelector(FRONT_TOAST_SELECTOR)
    if (next === front) {
      return
    }
    if (front) {
      resizes.unobserve(front)
    }
    front = next
    if (front) {
      resizes.observe(front)
    } else {
      wrapper.style.removeProperty(FRONT_TOAST_WIDTH_VAR)
    }
  }
  // Only toast arrivals, removals and front changes; sonner's per-frame style writes are not watched.
  const mutations = new MutationObserver(syncFront)
  mutations.observe(wrapper, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['data-front']
  })
  syncFront()
  return () => {
    mutations.disconnect()
    resizes.disconnect()
    wrapper.style.removeProperty(FRONT_TOAST_WIDTH_VAR)
  }
}

/**
 * Toasts hug their copy, so a folded stack would show peeks of different widths. Publishes the front
 * toast's width on the wrapper; main.css sizes the folded toasts behind it from that variable.
 */
export function useFrontToastWidth(wrapperRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const wrapper = wrapperRef.current
    return wrapper ? watchFrontToastWidth(wrapper) : undefined
  }, [wrapperRef])
}
