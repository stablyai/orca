import { widestPaletteWidth } from './palette-focus-and-fit'
import { PALETTE_BOTTOM_INSET_PX, PALETTE_EDGE_INSET_PX } from './palette-placement'
import { useLayoutEffect, type RefObject } from 'react'

export const BROWSER_FIND_BAR_ATTRIBUTE = 'data-browser-find-bar'
const BROWSER_LINK_STATUS_ATTRIBUTE = 'data-browser-link-status'
const BROWSER_LINK_STATUS_VISIBLE_ATTRIBUTE = 'data-browser-link-status-visible'
const PALETTE_TOP_PX = PALETTE_EDGE_INSET_PX

/** The palette's vertical limits as measured: below the find bar, above link bubbles. */
type PaletteEdgeClearance = { minTop: number; bottomInset: number }
/** Measures now; `left` (px from the bounds' edge) stands in for the palette's shown place. */
export type MeasurePaletteEdgeClearance = (left?: number) => PaletteEdgeClearance | null

function observePaletteEdgeClearance(
  bounds: HTMLElement,
  palette: HTMLElement,
  labelProbe: HTMLElement,
  updateTop: (top: number) => void,
  updateBottomInset?: (inset: number) => void
): { dispose: () => void; measureNow: MeasurePaletteEdgeClearance } {
  const measure = (left?: number): PaletteEdgeClearance => {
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
      return { minTop: PALETTE_TOP_PX, bottomInset: PALETTE_BOTTOM_INSET_PX }
    }
    const boundsRect = bounds.getBoundingClientRect()
    const paletteRect = palette.getBoundingClientRect()
    const paletteLeft =
      left === undefined ? paletteRect.left : boundsRect.left + bounds.clientLeft + left
    const minTop = findBar
      ? topLimitBelowFindBar(findBar, bounds, boundsRect, labelProbe, paletteLeft)
      : PALETTE_TOP_PX
    updateTop(minTop)
    if (!updateBottomInset) {
      return { minTop, bottomInset: PALETTE_BOTTOM_INSET_PX }
    }
    const paletteRight = paletteLeft + paletteRect.width
    const bottomInset = bottomInsetAboveBubbles(
      visibleBubbles,
      boundsRect,
      paletteLeft,
      paletteRight
    )
    updateBottomInset(bottomInset)
    return { minTop, bottomInset }
  }
  const frame = createMeasureFrame(measure)
  const resize = new ResizeObserver(frame.schedule)
  resize.observe(bounds)
  resize.observe(labelProbe)
  resize.observe(palette)
  const overlays = observeFindBarAndBubbles(
    bounds,
    palette,
    resize,
    updateBottomInset !== undefined,
    frame.schedule
  )
  overlays.refresh()
  measure()
  const observer = new MutationObserver(() => {
    overlays.refresh()
    frame.schedule()
  })
  observer.observe(bounds, { childList: true })
  const onTransitionEnd = (event: TransitionEvent): void => {
    if (event.propertyName === 'left' || event.propertyName === 'top') {
      frame.schedule()
    }
  }
  palette.addEventListener('transitionend', onTransitionEnd)
  palette.addEventListener('transitioncancel', onTransitionEnd)
  let disposed = false
  return {
    dispose: () => {
      disposed = true
      frame.dispose()
      palette.removeEventListener('transitionend', onTransitionEnd)
      palette.removeEventListener('transitioncancel', onTransitionEnd)
      resize.disconnect()
      observer.disconnect()
      overlays.disconnect()
    },
    // Why: a drag released before the next frame must save its rest against fresh limits, measured
    // where it comes to rest, not the ones from before its last move.
    measureNow: (left) => {
      if (disposed) {
        return null
      }
      frame.cancel()
      return measure(left)
    }
  }
}

function topLimitBelowFindBar(
  findBar: HTMLElement,
  bounds: HTMLElement,
  boundsRect: DOMRect,
  labelProbe: HTMLElement,
  paletteLeft: number
): number {
  const findRect = findBar.getBoundingClientRect()
  const overlaps =
    paletteLeft < findRect.right &&
    paletteLeft + widestPaletteWidth(bounds, labelProbe) > findRect.left
  return overlaps ? findRect.bottom - boundsRect.top + PALETTE_TOP_PX : PALETTE_TOP_PX
}

function bottomInsetAboveBubbles(
  bubbles: HTMLElement[],
  boundsRect: DOMRect,
  paletteLeft: number,
  paletteRight: number
): number {
  let bottomInset = PALETTE_BOTTOM_INSET_PX
  for (const bubble of bubbles) {
    const bubbleRect = bubble.getBoundingClientRect()
    if (bubbleRect.width <= 0 || bubbleRect.height <= 0) {
      continue
    }
    if (paletteLeft < bubbleRect.right && paletteRight > bubbleRect.left) {
      bottomInset = Math.max(
        bottomInset,
        Math.ceil(boundsRect.bottom - bubbleRect.top + PALETTE_EDGE_INSET_PX)
      )
    }
  }
  return bottomInset
}

/**
 * Coalesces observer-driven reads to one animation frame so inline style writes during drag
 * never trigger synchronous forced layout per pointermove.
 */
function createMeasureFrame(measure: () => void): {
  schedule: () => void
  cancel: () => void
  dispose: () => void
} {
  let pendingFrame: number | null = null
  let disposed = false
  const cancel = (): void => {
    if (pendingFrame !== null && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(pendingFrame)
    }
    pendingFrame = null
  }
  return {
    schedule: () => {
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
    },
    cancel,
    dispose: () => {
      disposed = true
      cancel()
    }
  }
}

/** Follows the find bar and link bubbles as they come and go; `refresh` looks for them again. */
function observeFindBarAndBubbles(
  bounds: HTMLElement,
  palette: HTMLElement,
  resize: ResizeObserver,
  bubblesMatter: boolean,
  onChange: () => void
): { refresh: () => void; disconnect: () => void } {
  let observedFind: HTMLElement | null | undefined
  let observedBubbles: HTMLElement[] = []
  let observingPalette = false
  const paletteStyles = new MutationObserver(onChange)
  const syncPaletteObserver = (): void => {
    const needed =
      Boolean(observedFind) ||
      (bubblesMatter &&
        observedBubbles.some((bubble) =>
          bubble.hasAttribute(BROWSER_LINK_STATUS_VISIBLE_ATTRIBUTE)
        ))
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
    syncPaletteObserver()
    onChange()
  })
  const observeInstead = (find: HTMLElement | null, bubbles: HTMLElement[]): void => {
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
  return {
    refresh: () => {
      const find = bounds.querySelector<HTMLElement>(`[${BROWSER_FIND_BAR_ATTRIBUTE}]`)
      const bubbles = Array.from(
        bounds.querySelectorAll<HTMLElement>(`[${BROWSER_LINK_STATUS_ATTRIBUTE}]`)
      )
      const bubblesChanged =
        bubbles.length !== observedBubbles.length ||
        bubbles.some((bubble, index) => bubble !== observedBubbles[index])
      if (find !== observedFind || bubblesChanged) {
        observeInstead(find, bubbles)
      }
      syncPaletteObserver()
    },
    disconnect: () => {
      styles.disconnect()
      paletteStyles.disconnect()
    }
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
  onBottomInsetChange?: (inset: number) => void,
  /** Set while observing: measures the limits now, for a drag ending before the next frame. */
  measureNowRef?: RefObject<MeasurePaletteEdgeClearance | null>
): void {
  useLayoutEffect(() => {
    const palette = paletteRef.current
    const labelProbe = labelProbeRef.current
    if (!placed || !bounds || !palette || !labelProbe) {
      return
    }
    const clearance = observePaletteEdgeClearance(
      bounds,
      palette,
      labelProbe,
      onMinTopChange,
      onBottomInsetChange
    )
    if (measureNowRef) {
      measureNowRef.current = clearance.measureNow
    }
    return () => {
      clearance.dispose()
      if (measureNowRef?.current === clearance.measureNow) {
        measureNowRef.current = null
      }
    }
  }, [
    bounds,
    placed,
    paletteRef,
    labelProbeRef,
    onMinTopChange,
    onBottomInsetChange,
    measureNowRef
  ])
}
