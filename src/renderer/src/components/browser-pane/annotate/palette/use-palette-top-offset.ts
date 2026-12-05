import { widestPaletteWidth } from './palette-focus-and-fit'
import { PALETTE_BOTTOM_INSET_PX, PALETTE_EDGE_INSET_PX } from './palette-placement'
import { useLayoutEffect, type RefObject } from 'react'

export const BROWSER_FIND_BAR_ATTRIBUTE = 'data-browser-find-bar'
const BROWSER_LINK_STATUS_ATTRIBUTE = 'data-browser-link-status'
const BROWSER_LINK_STATUS_VISIBLE_ATTRIBUTE = 'data-browser-link-status-visible'
const PALETTE_TOP_PX = PALETTE_EDGE_INSET_PX

function observePaletteEdgeClearance(
  bounds: HTMLElement,
  palette: HTMLElement,
  labelProbe: HTMLElement,
  updateTop: (top: number) => void,
  updateBottomInset?: (inset: number) => void
): () => void {
  const measure = (): void => {
    const findBar = bounds.querySelector<HTMLElement>(`[${BROWSER_FIND_BAR_ATTRIBUTE}]`)
    const visibleBubbles = updateBottomInset
      ? Array.from(
          bounds.querySelectorAll<HTMLElement>(`[${BROWSER_LINK_STATUS_VISIBLE_ATTRIBUTE}]`)
        )
      : []
    // Return before any getBoundingClientRect so normal drags never force a layout read per pointermove.
    if (!findBar && visibleBubbles.length === 0) {
      updateTop(PALETTE_TOP_PX)
      updateBottomInset?.(PALETTE_BOTTOM_INSET_PX)
      return
    }
    const boundsRect = bounds.getBoundingClientRect()
    const paletteRect = palette.getBoundingClientRect()
    if (!findBar) {
      updateTop(PALETTE_TOP_PX)
    } else {
      const findRect = findBar.getBoundingClientRect()
      const overlaps =
        paletteRect.left < findRect.right &&
        paletteRect.left + widestPaletteWidth(bounds, labelProbe) > findRect.left
      updateTop(overlaps ? findRect.bottom - boundsRect.top + PALETTE_TOP_PX : PALETTE_TOP_PX)
    }
    if (updateBottomInset) {
      let bottomInset = PALETTE_BOTTOM_INSET_PX
      for (const bubble of visibleBubbles) {
        const bubbleRect = bubble.getBoundingClientRect()
        if (bubbleRect.width <= 0 || bubbleRect.height <= 0) {
          continue
        }
        if (paletteRect.left < bubbleRect.right && paletteRect.right > bubbleRect.left) {
          bottomInset = Math.max(
            bottomInset,
            Math.ceil(boundsRect.bottom - bubbleRect.top + PALETTE_EDGE_INSET_PX)
          )
        }
      }
      updateBottomInset(bottomInset)
    }
  }
  let pendingFrame: number | null = null
  let disposed = false
  const cancelScheduledMeasure = (): void => {
    if (pendingFrame !== null && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(pendingFrame)
    }
    pendingFrame = null
  }
  // Coalesce observer-driven reads to one animation frame so inline style writes during drag
  // never trigger synchronous forced layout per pointermove.
  const scheduleMeasure = (): void => {
    if (disposed) {
      return
    }
    if (typeof requestAnimationFrame === 'undefined') {
      measure()
      return
    }
    if (pendingFrame !== null) {
      return
    }
    pendingFrame = requestAnimationFrame(() => {
      pendingFrame = null
      if (!disposed) {
        measure()
      }
    })
  }
  const resize = new ResizeObserver(scheduleMeasure)
  resize.observe(bounds)
  resize.observe(labelProbe)
  resize.observe(palette)
  let observedFind: HTMLElement | null | undefined
  let observedBubbles: HTMLElement[] = []
  let observingPalette = false
  const paletteStyles = new MutationObserver(scheduleMeasure)
  const syncPaletteObserver = (find: HTMLElement | null, bubbles: HTMLElement[]): void => {
    const needed =
      find !== null ||
      (updateBottomInset !== undefined &&
        bubbles.some((bubble) => bubble.hasAttribute(BROWSER_LINK_STATUS_VISIBLE_ATTRIBUTE)))
    if (needed === observingPalette) {
      return
    }
    observingPalette = needed
    if (needed) {
      paletteStyles.observe(palette, { attributes: true, attributeFilter: ['style'] })
    } else {
      paletteStyles.disconnect()
    }
  }
  const styles = new MutationObserver(() => {
    syncPaletteObserver(observedFind ?? null, observedBubbles)
    scheduleMeasure()
  })
  const refresh = (immediate = false): void => {
    const find = bounds.querySelector<HTMLElement>(`[${BROWSER_FIND_BAR_ATTRIBUTE}]`)
    const bubbles = Array.from(
      bounds.querySelectorAll<HTMLElement>(`[${BROWSER_LINK_STATUS_ATTRIBUTE}]`)
    )
    const bubblesChanged =
      bubbles.length !== observedBubbles.length ||
      bubbles.some((bubble, index) => bubble !== observedBubbles[index])
    if (find !== observedFind || bubblesChanged) {
      if (observedFind) {
        resize.unobserve(observedFind)
      }
      for (const bubble of observedBubbles) {
        resize.unobserve(bubble)
      }
      observedFind = find
      observedBubbles = bubbles
      styles.disconnect()
      if (find) {
        resize.observe(find)
        styles.observe(find, { attributes: true, attributeFilter: ['style', 'class'] })
      }
      for (const bubble of bubbles) {
        resize.observe(bubble)
        styles.observe(bubble, {
          attributes: true,
          attributeFilter: ['style', 'class', BROWSER_LINK_STATUS_VISIBLE_ATTRIBUTE]
        })
      }
    }
    syncPaletteObserver(observedFind ?? null, observedBubbles)
    if (immediate) {
      measure()
    } else {
      scheduleMeasure()
    }
  }
  refresh(true)
  const observer = new MutationObserver(() => refresh())
  observer.observe(bounds, { childList: true })
  const onTransitionEnd = (event: TransitionEvent): void => {
    if (event.propertyName === 'left' || event.propertyName === 'top') {
      scheduleMeasure()
    }
  }
  palette.addEventListener('transitionend', onTransitionEnd)
  palette.addEventListener('transitioncancel', onTransitionEnd)
  return () => {
    disposed = true
    cancelScheduledMeasure()
    palette.removeEventListener('transitionend', onTransitionEnd)
    palette.removeEventListener('transitioncancel', onTransitionEnd)
    resize.disconnect()
    observer.disconnect()
    styles.disconnect()
    paletteStyles.disconnect()
  }
}

/**
 * Reports the vertical limits the palette must stay within: below an overlapping find bar at the top, and
 * above any visible link status bubble at the bottom. Gated on `placed` so mount `left=0` never causes a false overlap.
 */
export function usePaletteTopOffset(
  bounds: HTMLElement | null,
  paletteRef: RefObject<HTMLElement | null>,
  labelProbeRef: RefObject<HTMLElement | null>,
  placed: boolean,
  onMinTopChange: (top: number) => void,
  onBottomInsetChange?: (inset: number) => void
): void {
  useLayoutEffect(() => {
    const palette = paletteRef.current
    const labelProbe = labelProbeRef.current
    if (!placed || !bounds || !palette || !labelProbe) {
      return
    }
    return observePaletteEdgeClearance(
      bounds,
      palette,
      labelProbe,
      onMinTopChange,
      onBottomInsetChange
    )
  }, [bounds, placed, paletteRef, labelProbeRef, onMinTopChange, onBottomInsetChange])
}
