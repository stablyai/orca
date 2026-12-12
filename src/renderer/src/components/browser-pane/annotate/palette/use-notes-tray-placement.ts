import { useLayoutEffect, useState, type CSSProperties, type RefObject } from 'react'

const TRAY_WIDTH_PX = 320
const EDGE_PX = 12
const GAP_PX = 6

function observeNotesTrayPlacement(
  container: HTMLElement,
  chip: HTMLElement,
  onPlacement: (next: (current: CSSProperties | undefined) => CSSProperties | undefined) => void
): () => void {
  const measure = (): void => {
    const area = container.getBoundingClientRect()
    const anchor = chip.getBoundingClientRect()
    const palette = chip.closest('[data-browser-annotate-palette]')
    const paletteRect = palette?.getBoundingClientRect()
    const hint = container.querySelector<HTMLElement>('[data-browser-annotate-hint]')
    const hintRect = hint?.getBoundingClientRect()
    let aboveEdge =
      paletteRect && paletteRect.height > 0 ? Math.min(anchor.top, paletteRect.top) : anchor.top
    let belowEdge =
      paletteRect && paletteRect.height > 0
        ? Math.max(anchor.bottom, paletteRect.bottom)
        : anchor.bottom
    if (hintRect && hintRect.height > 0) {
      if (hintRect.top < aboveEdge) {
        aboveEdge = Math.min(aboveEdge, hintRect.top)
      } else if (hintRect.bottom > belowEdge) {
        belowEdge = Math.max(belowEdge, hintRect.bottom)
      }
    }
    const width = Math.min(TRAY_WIDTH_PX, area.width - EDGE_PX * 2)
    const left = Math.min(Math.max(EDGE_PX, anchor.left - area.left), area.width - width - EDGE_PX)
    const below = belowEdge - area.top + GAP_PX
    const above = area.bottom - aboveEdge + GAP_PX
    const top = below <= above ? below : 'auto'
    const bottom = below <= above ? 'auto' : above
    onPlacement((current) =>
      current?.top === top &&
      current.bottom === bottom &&
      current.left === left &&
      current.width === width
        ? current
        : {
            top,
            left,
            right: 'auto',
            bottom,
            width,
            maxHeight: `calc(100% - ${(top === 'auto' ? above : below) + EDGE_PX}px)`
          }
    )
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
  const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(scheduleMeasure)
  resize?.observe(container)
  resize?.observe(chip)
  let observedHint: HTMLElement | null = null
  const syncHint = (): void => {
    const hint = container.querySelector<HTMLElement>('[data-browser-annotate-hint]')
    if (hint === observedHint) {
      return
    }
    if (observedHint) {
      resize?.unobserve(observedHint)
    }
    observedHint = hint
    if (observedHint) {
      resize?.observe(observedHint)
    }
  }
  syncHint()
  measure()
  // The palette moves by its inline left/top (drag, find bar), and a hint pill can mount/resize above it.
  const palette = chip.closest('[data-browser-annotate-palette]')
  const moves = palette ? new MutationObserver(scheduleMeasure) : null
  if (palette) {
    moves?.observe(palette, { attributes: true, attributeFilter: ['style'] })
  }
  const hintObserver = new MutationObserver(() => {
    syncHint()
    scheduleMeasure()
  })
  hintObserver.observe(container, { childList: true })
  const onTransitionEnd = (event: TransitionEvent): void => {
    if (event.propertyName === 'left' || event.propertyName === 'top') {
      scheduleMeasure()
    }
  }
  if (palette instanceof HTMLElement) {
    palette.addEventListener('transitionend', onTransitionEnd)
    palette.addEventListener('transitioncancel', onTransitionEnd)
  }
  return () => {
    disposed = true
    cancelScheduledMeasure()
    if (palette instanceof HTMLElement) {
      palette.removeEventListener('transitionend', onTransitionEnd)
      palette.removeEventListener('transitioncancel', onTransitionEnd)
    }
    resize?.disconnect()
    moves?.disconnect()
    hintObserver.disconnect()
  }
}

/**
 * Places the notes list under the palette's "N notes" chip (above it when the palette sits low, where there's more
 * room), so it opens where it was asked for. Follows the chip when the palette moves or the page area resizes;
 * undefined (the default corner) while the list is closed.
 */
export function useNotesTrayPlacement(
  containerRef: RefObject<HTMLElement | null>,
  open: boolean
): CSSProperties | undefined {
  const [placement, setPlacement] = useState<CSSProperties | undefined>()

  useLayoutEffect(() => {
    const container = containerRef.current
    const chip = container?.querySelector<HTMLElement>('[data-browser-annotate-notes-chip]')
    if (!open || !container || !chip) {
      return
    }
    return observeNotesTrayPlacement(container, chip, setPlacement)
  }, [containerRef, open])

  return open ? placement : undefined
}
