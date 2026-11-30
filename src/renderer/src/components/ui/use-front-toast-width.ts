import { useEffect, type RefObject } from 'react'

const FRONT_TOAST_WIDTH_VAR = '--front-toast-width'

const TOAST_SELECTOR = '[data-sonner-toast]'
const FRONT_TOAST_SELECTOR = `${TOAST_SELECTOR}[data-front="true"][data-removed="false"]`

function watchFrontToastWidths(wrapper: HTMLElement): () => void {
  const fronts = new Map<HTMLElement, Element>()
  // Why a ResizeObserver: it reports after layout and before paint, so the folded toasts never
  // paint at a stale width when the front toast's copy changes in place.
  const resizes = new ResizeObserver((entries) => {
    for (const { target, borderBoxSize } of entries) {
      const stack = target.parentElement
      if (stack && fronts.get(stack) === target) {
        const width = borderBoxSize[0]?.inlineSize ?? 0
        if (width > 0) {
          stack.style.setProperty(FRONT_TOAST_WIDTH_VAR, `${width}px`)
        } else {
          stack.style.removeProperty(FRONT_TOAST_WIDTH_VAR)
        }
      }
    }
  })
  const syncFronts = (): void => {
    for (const [stack, front] of fronts) {
      if (
        front.parentElement !== stack ||
        !wrapper.contains(front) ||
        !front.matches(FRONT_TOAST_SELECTOR)
      ) {
        resizes.unobserve(front)
        stack.style.removeProperty(FRONT_TOAST_WIDTH_VAR)
        fronts.delete(stack)
      }
    }
    for (const front of wrapper.querySelectorAll(
      `[data-sonner-toaster] > ${FRONT_TOAST_SELECTOR}`
    )) {
      const stack = front.parentElement!
      if (!fronts.has(stack)) {
        fronts.set(stack, front)
        resizes.observe(front, { box: 'border-box' })
      }
    }
  }
  const mutations = new MutationObserver((records) => {
    // Skip copy updates inside a card. The resize observer handles a width change there.
    if (
      records.some(
        ({ type, target }) =>
          type === 'attributes' || !(target instanceof Element && target.closest(TOAST_SELECTOR))
      )
    ) {
      syncFronts()
    }
  })
  mutations.observe(wrapper, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['data-front', 'data-removed']
  })
  syncFronts()
  return () => {
    mutations.disconnect()
    resizes.disconnect()
    for (const stack of fronts.keys()) {
      stack.style.removeProperty(FRONT_TOAST_WIDTH_VAR)
    }
  }
}

/**
 * Toasts hug their copy, so a folded stack would show peeks of different widths. Publishes the front
 * toast's width on its stack; main.css sizes the folded toasts behind it from that variable.
 */
export function useFrontToastWidth(wrapperRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const wrapper = wrapperRef.current
    return wrapper ? watchFrontToastWidths(wrapper) : undefined
  }, [wrapperRef])
}
