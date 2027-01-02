import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { holdPtyResizesForPanelDrag } from '@/lib/pane-manager/pane-layout/pty-resize-hold-for-drag'

type UseSidebarResizeOptions<T extends HTMLElement> = {
  isOpen: boolean
  width: number
  minWidth: number
  maxWidth: number
  deltaSign: 1 | -1
  renderedExtraWidth?: number
  setWidth: (width: number) => void
  /** When this changes mid-drag (for example, the resized panel), cancel the drag without saving. */
  cancelKey?: string
  onDraftWidthChange?: (width: number) => void
  /** 'y' resizes a stacked section's height; `width` options then mean height. */
  axis?: 'x' | 'y'
  /** Content-sized sections start a drag from what is on screen, not the saved size. */
  measureStartSize?: (container: T) => number
  /** Read at drag start from live layout, so the limit never trails the space actually free. */
  measureMaxSize?: (container: T) => number
  applyRenderedSize?: (container: T, size: number) => void
  /** Adjusts a moved drag's clamped end size before it is drawn and saved. */
  resolveFinalWidth?: (draft: number, start: number) => number
  /** Every drag's end, after the final size is applied and before `setWidth`: the size the drag
   *  ended at, or null when it ended where it started. `setWidth` alone skips a drag that ends at the
   *  current size. */
  onResizeEnd?: (movedTo: number | null) => void
}

type UseSidebarResizeResult<T extends HTMLElement> = {
  containerRef: React.RefObject<T | null>
  isResizing: boolean
  onResizeStart: (event: React.MouseEvent) => void
}

export function clampSidebarResizeWidth(width: number, minWidth: number, maxWidth: number): number {
  return Math.min(maxWidth, Math.max(minWidth, width))
}

export function getRenderedSidebarWidthCssValue(
  isOpen: boolean,
  width: number,
  renderedExtraWidth: number
): string {
  return isOpen ? `${width + renderedExtraWidth}px` : '0px'
}

export function getNextSidebarResizeWidth({
  clientX,
  startX,
  startWidth,
  deltaSign,
  minWidth,
  maxWidth
}: {
  clientX: number
  startX: number
  startWidth: number
  deltaSign: 1 | -1
  minWidth: number
  maxWidth: number
}): number {
  const delta = (clientX - startX) * deltaSign
  // Back at the start, or shrinking something already under its minimum, changes nothing.
  if (delta === 0 || (delta < 0 && startWidth < minWidth)) {
    return startWidth
  }
  return clampSidebarResizeWidth(startWidth + delta, minWidth, maxWidth)
}

export function useSidebarResize<T extends HTMLElement>({
  isOpen,
  width,
  minWidth,
  maxWidth,
  deltaSign,
  renderedExtraWidth = 0,
  setWidth,
  cancelKey,
  onDraftWidthChange,
  axis = 'x',
  measureStartSize,
  measureMaxSize,
  applyRenderedSize,
  resolveFinalWidth,
  onResizeEnd
}: UseSidebarResizeOptions<T>): UseSidebarResizeResult<T> {
  const containerRef = useRef<T | null>(null)
  const dragRef = useRef<AbortController | null>(null)
  const dragCancelKeyRef = useRef(cancelKey)
  const startXRef = useRef(0)
  const startWidthRef = useRef(width)
  const draftWidthRef = useRef(width)
  const measuredMaxWidthRef = useRef<number | null>(null)
  const frameRef = useRef<number | null>(null)
  const overlayRef = useRef<HTMLDivElement | null>(null)
  const releasePtyResizesRef = useRef<(() => void) | null>(null)
  const [isResizing, setIsResizing] = useState(false)

  const removeDragOverlay = useCallback(() => {
    const overlay = overlayRef.current
    if (overlay && overlay.parentNode) {
      overlay.parentNode.removeChild(overlay)
    }
    overlayRef.current = null
  }, [])

  const releasePtyResizes = useCallback(() => {
    releasePtyResizesRef.current?.()
    releasePtyResizesRef.current = null
  }, [])

  const resetDocumentStyles = useCallback(() => {
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
    removeDragOverlay()
  }, [removeDragOverlay])

  const applyRenderedWidth = useCallback(
    (nextWidth: number) => {
      const container = containerRef.current
      if (!container) {
        return
      }

      if (applyRenderedSize) {
        applyRenderedSize(container, nextWidth)
        return
      }
      // Keep live drag width out of React props so unrelated renders cannot reset it to the persisted width.
      container.style.width = getRenderedSidebarWidthCssValue(isOpen, nextWidth, renderedExtraWidth)
    },
    [applyRenderedSize, isOpen, renderedExtraWidth]
  )

  useLayoutEffect(() => {
    const cancelled = dragRef.current !== null && dragCancelKeyRef.current !== cancelKey
    if (cancelled) {
      // The resized panel changed mid-drag (for example a keyboard shortcut): drop the gesture
      // instead of saving its draft width to the new panel, then draw that panel's own width.
      dragRef.current?.abort()
      dragRef.current = null
      setIsResizing(false)
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current)
        frameRef.current = null
      }
      resetDocumentStyles()
    }
    dragCancelKeyRef.current = cancelKey
    if (dragRef.current) {
      return
    }

    draftWidthRef.current = width
    // Draw the restored panel width before releasing the hold, so terminal observers fit the final layout.
    applyRenderedWidth(width)
    if (cancelled) {
      releasePtyResizes()
    }
    onDraftWidthChange?.(width)
    if (cancelled) {
      onResizeEnd?.(null)
    }
  }, [
    applyRenderedWidth,
    cancelKey,
    onDraftWidthChange,
    onResizeEnd,
    releasePtyResizes,
    resetDocumentStyles,
    width
  ])

  const stopResize = useCallback(() => {
    if (!dragRef.current) {
      return
    }

    dragRef.current.abort()
    dragRef.current = null
    setIsResizing(false)

    if (frameRef.current !== null) {
      cancelAnimationFrame(frameRef.current)
      frameRef.current = null
    }

    resetDocumentStyles()

    // A press without movement (or a double-click) must not save the measured start size.
    const moved = draftWidthRef.current !== startWidthRef.current
    // The limit can drop mid-drag, such as when the other sidebar opens.
    const limit = measuredMaxWidthRef.current ?? maxWidth
    const clamped = Math.min(limit, draftWidthRef.current)
    const finalWidth = moved
      ? (resolveFinalWidth?.(clamped, startWidthRef.current) ?? clamped)
      : width
    applyRenderedWidth(finalWidth)
    releasePtyResizes()
    onDraftWidthChange?.(finalWidth)
    onResizeEnd?.(moved ? finalWidth : null)
    if (finalWidth !== width) {
      setWidth(finalWidth)
    }
  }, [
    applyRenderedWidth,
    maxWidth,
    onDraftWidthChange,
    onResizeEnd,
    releasePtyResizes,
    resetDocumentStyles,
    resolveFinalWidth,
    setWidth,
    width
  ])

  const handleMouseMove = useCallback(
    (event: MouseEvent) => {
      if (!dragRef.current) {
        return
      }
      // The mouseup can land outside the window (OS chrome, another monitor), so release on a buttonless move.
      if ((event.buttons & 1) === 0) {
        stopResize()
        return
      }

      const nextWidth = getNextSidebarResizeWidth({
        clientX: axis === 'y' ? event.clientY : event.clientX,
        startX: startXRef.current,
        startWidth: startWidthRef.current,
        deltaSign,
        minWidth,
        maxWidth: measuredMaxWidthRef.current ?? maxWidth
      })
      if (nextWidth === draftWidthRef.current) {
        return
      }

      draftWidthRef.current = nextWidth
      if (frameRef.current !== null) {
        return
      }

      frameRef.current = window.requestAnimationFrame(() => {
        frameRef.current = null
        applyRenderedWidth(draftWidthRef.current)
        onDraftWidthChange?.(draftWidthRef.current)
      })
    },
    [applyRenderedWidth, axis, deltaSign, maxWidth, minWidth, onDraftWidthChange, stopResize]
  )

  // Stable listeners read the latest handlers, so a re-render mid-drag neither tears the gesture down nor leaves it on stale props.
  const dragHandlersRef = useRef({ move: handleMouseMove, stop: stopResize })
  useLayoutEffect(() => {
    dragHandlersRef.current = { move: handleMouseMove, stop: stopResize }
  })

  useEffect(() => {
    return () => {
      if (!dragRef.current) {
        return
      }
      dragRef.current.abort()
      dragRef.current = null
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current)
        frameRef.current = null
      }
      resetDocumentStyles()
      releasePtyResizes()
    }
  }, [releasePtyResizes, resetDocumentStyles])

  const onResizeStart = useCallback(
    (event: React.MouseEvent) => {
      event.preventDefault()
      const container = containerRef.current
      const startWidth = container && measureStartSize ? measureStartSize(container) : width
      measuredMaxWidthRef.current = container && measureMaxSize ? measureMaxSize(container) : null
      const cursor = axis === 'y' ? 'row-resize' : 'col-resize'
      dragRef.current?.abort()
      const drag = new AbortController()
      dragRef.current = drag
      const { signal } = drag
      const stop = (): void => dragHandlersRef.current.stop()
      window.addEventListener('mousemove', (move) => dragHandlersRef.current.move(move), { signal })
      window.addEventListener('mouseup', stop, { signal })
      window.addEventListener('blur', stop, { signal })
      releasePtyResizes()
      if (axis === 'x') {
        releasePtyResizesRef.current = holdPtyResizesForPanelDrag()
      }
      setIsResizing(true)
      startXRef.current = axis === 'y' ? event.clientY : event.clientX
      startWidthRef.current = startWidth
      draftWidthRef.current = startWidth
      onDraftWidthChange?.(startWidth)
      document.body.style.cursor = cursor
      document.body.style.userSelect = 'none'

      // A viewport overlay captures mouseup over native plugins such as PDF embeds, preventing a stuck resize.
      if (!overlayRef.current) {
        const overlay = document.createElement('div')
        overlay.style.position = 'fixed'
        overlay.style.inset = '0'
        overlay.style.zIndex = '2147483647'
        overlay.style.cursor = cursor
        overlay.style.background = 'transparent'
        document.body.appendChild(overlay)
        overlayRef.current = overlay
      }
    },
    [axis, measureMaxSize, measureStartSize, onDraftWidthChange, releasePtyResizes, width]
  )

  return { containerRef, isResizing, onResizeStart }
}
