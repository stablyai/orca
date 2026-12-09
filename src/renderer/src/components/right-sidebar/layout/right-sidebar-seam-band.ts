import { useEffect, useRef, type RefObject } from 'react'

/** How far past the seam a press starts the resize; the visible handle overlays the first 4 px. */
const RIGHT_SIDEBAR_SEAM_BAND_PX = 8

/** Starts at the seam, not past the handle: a sticky header or a fractional zoom can sit over it. */
function isInRightSidebarSeamBand(clientX: number, seamLeft: number): boolean {
  const offset = clientX - seamLeft
  return offset >= 0 && offset < RIGHT_SIDEBAR_SEAM_BAND_PX
}

type SeamBandProps = Pick<
  React.HTMLAttributes<HTMLElement>,
  | 'onPointerDownCapture'
  | 'onPointerCancelCapture'
  | 'onMouseDownCapture'
  | 'onPointerMoveCapture'
  | 'onPointerLeave'
>

function setSeamHot(
  hotRef: RefObject<HTMLElement | null>,
  handleRef: RefObject<HTMLElement | null>,
  element: HTMLElement | null,
  on: boolean
): void {
  if (!element || (hotRef.current === element) === on) {
    return
  }
  hotRef.current = on ? element : null
  element.toggleAttribute('data-right-sidebar-seam-hover', on)
  handleRef.current?.toggleAttribute('data-seam-hover', on)
}

/** Extends the resize grab into the panel's edge without an overlay, so wheel and touch scrolling
 *  stay native and the workspace's scrollbars stay uncovered. Spread the result on the panel column. */
export function useRightSidebarSeamBand({
  enabled,
  containerRef,
  handleRef,
  startResize
}: {
  /** False while the panel is collapsed. */
  enabled: boolean
  /** The sidebar's outer box; its left edge is the seam. */
  containerRef: RefObject<HTMLElement | null>
  handleRef: RefObject<HTMLElement | null>
  startResize: (event: React.MouseEvent) => void
}): SeamBandProps {
  const pressRef = useRef(false)
  const hotRef = useRef<HTMLElement | null>(null)
  const seamLeftRef = useRef<number | null>(null)
  const getSeamLeft = (fresh: boolean): number | undefined => {
    if (!fresh && seamLeftRef.current !== null) {
      return seamLeftRef.current
    }
    const seam = containerRef.current?.getBoundingClientRect().left
    seamLeftRef.current = seam ?? null
    return seam
  }
  const inBand = (event: React.MouseEvent<HTMLElement>, fresh: boolean): boolean => {
    const target = event.target
    if (
      !enabled ||
      !(target instanceof Node) ||
      // React portals (dialogs, menus) bubble here without being inside the panel.
      !event.currentTarget.contains(target) ||
      // The handle starts its own resize.
      handleRef.current?.contains(target)
    ) {
      return false
    }
    const seam = getSeamLeft(fresh)
    return seam !== undefined && isInRightSidebarSeamBand(event.clientX, seam)
  }
  useEffect(() => {
    seamLeftRef.current = null
    if (!enabled) {
      // Collapsing under a still pointer fires no leave event.
      setSeamHot(hotRef, handleRef, hotRef.current, false)
      return
    }
    const invalidate = (): void => {
      seamLeftRef.current = null
    }
    window.addEventListener('resize', invalidate)
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(invalidate) : null
    const container = containerRef.current
    if (observer && container) {
      observer.observe(container)
      if (container.parentElement) {
        observer.observe(container.parentElement)
      }
    }
    return () => {
      window.removeEventListener('resize', invalidate)
      observer?.disconnect()
      seamLeftRef.current = null
    }
  }, [enabled, containerRef, handleRef])
  return {
    onPointerDownCapture: (event) => {
      // Mouse only: touch and pen presses keep reaching rows and scrolling natively. macOS
      // Ctrl+click is a context-menu press.
      pressRef.current =
        event.pointerType === 'mouse' && event.button === 0 && !event.ctrlKey && inBand(event, true)
      if (pressRef.current) {
        // Row drag sensors and menus never see a press that becomes a resize.
        event.stopPropagation()
      }
    },
    onPointerCancelCapture: () => {
      pressRef.current = false
    },
    onMouseDownCapture: (event) => {
      if (!pressRef.current) {
        return
      }
      pressRef.current = false
      event.stopPropagation()
      // Prevents default too: no text selection, focus move or native file drag.
      startResize(event)
    },
    onPointerMoveCapture: (event) => {
      if (event.pointerType === 'mouse') {
        setSeamHot(
          hotRef,
          handleRef,
          event.currentTarget,
          event.buttons === 0 && inBand(event, false)
        )
      }
    },
    onPointerLeave: (event) => {
      seamLeftRef.current = null
      setSeamHot(hotRef, handleRef, event.currentTarget, false)
    }
  }
}
