import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type RefObject
} from 'react'
import {
  DEFAULT_ANNOTATE_PALETTE_POSITION,
  type AnnotatePalettePosition
} from './annotate-palette-position-store'
import {
  PALETTE_BOTTOM_INSET_PX,
  PALETTE_EDGE_INSET_PX,
  clampPaletteOffset,
  paletteCanMoveY,
  paletteMeasuredLayout,
  paletteHintPlacement,
  paletteReanchor,
  paletteShownPosition,
  type PaletteLayout
} from './palette-placement'
import {
  measurePaletteSizes,
  paletteDragLimits,
  paletteKeyMove,
  samePaletteSizes
} from './palette-drag-geometry'
import { startPalettePointerDrag, type ActivePaletteDrag } from './palette-pointer-drag'
import type { MeasurePaletteEdgeClearance } from './use-palette-top-offset'

const SNAP_ANIMATION_MS = 180

type PaletteDragOptions = {
  bounds: HTMLElement | null
  paletteRef: RefObject<HTMLElement | null>
  position: AnnotatePalettePosition
  minTop: number
  bottomInset?: number
  onPositionChange: (position: AnnotatePalettePosition) => void
  hintHeight?: number
  /** Measures the vertical limits now; a drag released before the next frame reads them here. */
  measureEdgeClearanceRef?: RefObject<MeasurePaletteEdgeClearance | null>
}

type PaletteDragResult = {
  left: number | null
  top: number
  canMove: boolean
  dragging: boolean
  snapping: boolean
  shownPosition: AnnotatePalettePosition
  hintPlacement: CSSProperties
  gripProps: Pick<
    React.HTMLAttributes<HTMLElement>,
    'onPointerDown' | 'onDoubleClick' | 'onKeyDown'
  >
}

/** Placement and drag for a palette inside a bounds element, on both axes. */
export function usePaletteDrag({
  bounds,
  paletteRef,
  position,
  minTop,
  bottomInset = PALETTE_BOTTOM_INSET_PX,
  onPositionChange,
  hintHeight,
  measureEdgeClearanceRef
}: PaletteDragOptions): PaletteDragResult {
  const { x, y } = position
  const { topMin, bottomClearance } = paletteDragLimits(minTop, bottomInset)
  const [layout, setLayout] = useState<PaletteLayout | null>(null)
  const [dragging, setDragging] = useState(false)
  const [snapping, setSnapping] = useState(false)
  const snapTimerRef = useRef<number | undefined>(undefined)
  // A drag in progress reads the latest limits, so moving over a find bar or bottom bubble still clears it.
  const topMinRef = useRef(topMin)
  const bottomClearanceRef = useRef(bottomClearance)
  const dragRef = useRef<ActivePaletteDrag | null>(null)

  useLayoutEffect(() => {
    topMinRef.current = topMin
    bottomClearanceRef.current = bottomClearance
    const drag = dragRef.current
    const palette = paletteRef.current
    if (drag && palette) {
      const clampedTop = clampPaletteOffset(
        drag.rawTop,
        drag.sizes.boundsHeight - bottomClearance,
        drag.sizes.paletteHeight,
        topMin
      )
      const nextTop = `${clampedTop}px`
      if (palette.style.top !== nextTop) {
        palette.style.top = nextTop
      }
      return
    }
    setLayout((prev) =>
      prev
        ? paletteMeasuredLayout(prev, prev, { x: prev.x, y: prev.y }, topMin, bottomClearance)
        : prev
    )
  }, [topMin, bottomClearance, paletteRef])

  useLayoutEffect(() => {
    const palette = paletteRef.current
    if (!bounds || !palette) {
      return
    }
    const measure = (): void => {
      const rawSizes = measurePaletteSizes(bounds, palette)
      if (rawSizes.boundsWidth === 0) {
        dragRef.current?.end(false)
        return
      }
      const drag = dragRef.current
      if (drag) {
        if (!samePaletteSizes(rawSizes, drag.sizes)) {
          drag.end(false)
        } else {
          return
        }
      }
      setLayout((prev) =>
        paletteMeasuredLayout(
          prev,
          rawSizes,
          { x, y },
          topMinRef.current,
          bottomClearanceRef.current
        )
      )
    }
    measure()
    if (typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(measure)
    observer.observe(bounds)
    observer.observe(palette)
    return () => observer.disconnect()
  }, [bounds, paletteRef, x, y])

  // Unmount mid-drag (Done, Esc, navigation) must still give pointer input back to the page.
  useEffect(() => {
    const drag = dragRef
    const timer = snapTimerRef
    return () => {
      drag.current?.end(false)
      window.clearTimeout(timer.current)
    }
  }, [])

  const canMoveX =
    layout !== null && layout.boundsWidth - layout.paletteWidth - PALETTE_EDGE_INSET_PX * 2 > 0
  const canMoveY =
    layout !== null &&
    paletteCanMoveY(
      layout.boundsHeight,
      layout.paletteHeight,
      layout.topMin,
      layout.bottomClearance ?? 0
    )
  const canMove = canMoveX || canMoveY
  const shownPosition = layout ? paletteShownPosition(layout) : position

  const commitPosition = (
    next: AnnotatePalettePosition,
    animate: boolean,
    reanchor: 'both' | 'x' | 'y' | 'none' = 'both'
  ): void => {
    if (animate) {
      setSnapping(true)
      window.clearTimeout(snapTimerRef.current)
      snapTimerRef.current = window.setTimeout(() => setSnapping(false), SNAP_ANIMATION_MS)
    }
    const clamped = { x: Math.min(1, Math.max(0, next.x)), y: Math.min(1, Math.max(0, next.y)) }
    if (clamped.x === x && clamped.y === y && layout && reanchor !== 'none') {
      const axis = reanchor === 'both' ? undefined : reanchor
      setLayout(paletteReanchor(layout, clamped, topMinRef.current, axis))
    }
    onPositionChange(clamped)
  }

  return {
    left: layout?.left ?? null,
    top: layout?.top ?? topMin,
    canMove,
    dragging,
    snapping,
    shownPosition,
    hintPlacement: layout ? paletteHintPlacement(layout, hintHeight) : {},
    gripProps: {
      onPointerDown: (event) => {
        const palette = paletteRef.current
        if (event.button !== 0 || !layout || !canMove || !bounds || !palette || dragRef.current) {
          return
        }
        startPalettePointerDrag({
          event,
          layout,
          bounds,
          palette,
          position,
          topMinRef,
          bottomClearanceRef,
          refreshLimits: (restLeft) => {
            const clearance = measureEdgeClearanceRef?.current?.(restLeft)
            if (clearance) {
              const limits = paletteDragLimits(clearance.minTop, clearance.bottomInset)
              topMinRef.current = limits.topMin
              bottomClearanceRef.current = limits.bottomClearance
            }
          },
          dragRef,
          setDragging,
          setLayout,
          commitPosition
        })
      },
      onDoubleClick: () => commitPosition(DEFAULT_ANNOTATE_PALETTE_POSITION, true),
      onKeyDown: (event) => {
        if (dragRef.current) {
          return
        }
        const move = paletteKeyMove(
          event.key,
          event.shiftKey,
          shownPosition,
          position,
          canMoveX,
          canMoveY
        )
        if (move === null) {
          return
        }
        event.preventDefault()
        if (move.moves) {
          commitPosition(move.next, false, move.axis)
        }
      }
    }
  }
}
