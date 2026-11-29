import { useRef, type RefObject } from 'react'

/** The visible handle overlays the seam's first 4 px; this band extends the grab to 8 px. */
export const RIGHT_SIDEBAR_SEAM_HANDLE_PX = 4
export const RIGHT_SIDEBAR_SEAM_BAND_PX = 8

export function isInRightSidebarSeamBand(clientX: number, seamLeft: number): boolean {
  const offset = clientX - seamLeft
  return offset >= RIGHT_SIDEBAR_SEAM_HANDLE_PX && offset < RIGHT_SIDEBAR_SEAM_BAND_PX
}

type SeamBandProps = Pick<
  React.HTMLAttributes<HTMLElement>,
  'onPointerDownCapture' | 'onMouseDownCapture' | 'onMouseMoveCapture' | 'onMouseLeave'
>

/** Extends the resize grab into the panel's edge without an overlay, so wheel and touch scrolling
 *  stay native and the workspace's scrollbars stay uncovered. Spread the result on the panel column. */
export function useRightSidebarSeamBand({
  containerRef,
  handleRef,
  startResize
}: {
  /** The sidebar's outer box; its left edge is the seam. */
  containerRef: RefObject<HTMLElement | null>
  handleRef: RefObject<HTMLElement | null>
  startResize: (event: React.MouseEvent) => void
}): SeamBandProps {
  const pressRef = useRef(false)
  const hotRef = useRef<HTMLElement | null>(null)
  const inBand = (event: React.MouseEvent): boolean => {
    const seam = containerRef.current?.getBoundingClientRect().left
    return seam !== undefined && isInRightSidebarSeamBand(event.clientX, seam)
  }
  const setHot = (element: HTMLElement, on: boolean): void => {
    if ((hotRef.current === element) === on) {
      return
    }
    hotRef.current = on ? element : null
    element.toggleAttribute('data-right-sidebar-seam-hover', on)
    handleRef.current?.toggleAttribute('data-seam-hover', on)
  }
  return {
    onPointerDownCapture: (event) => {
      // Mouse only: touch and pen presses keep reaching rows and scrolling natively.
      pressRef.current = event.pointerType === 'mouse' && event.button === 0 && inBand(event)
      if (pressRef.current) {
        // Row drag sensors and menus never see a press that becomes a resize.
        event.stopPropagation()
      }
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
    onMouseMoveCapture: (event) => {
      if (event.buttons === 0) {
        setHot(event.currentTarget, inBand(event))
      }
    },
    onMouseLeave: (event) => setHot(event.currentTarget, false)
  }
}
