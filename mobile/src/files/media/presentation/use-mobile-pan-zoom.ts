import type React from 'react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  type PanZoomInsets,
  type PanZoomPoint,
  type PanZoomSize,
  type PanZoomView,
  getPanZoomFitScale,
  getPanZoomViewOffset
} from '../../../../../src/shared/document-preview/pan-zoom-view'
import type { ImageViewerSwipe, MobilePanZoomDismiss } from '../../../components/image-viewer-swipe'
import { useBackClaim } from '../../../navigation/use-back-claim'
import {
  containedPanZoomView,
  mobilePanZoomHandlers,
  type PanZoomGeometry
} from './mobile-pan-zoom-pointers'

export type { MobilePanZoomDismiss }

// Past the last image the drag still follows the finger, but only this far.
const SWIPE_END_RESISTANCE = 0.3

export type MobilePanZoomInsets = PanZoomInsets & { topCornerWidth?: number }

type Pinch = { mid: PanZoomPoint; distance: number }
type Tap = { at: number; point: PanZoomPoint }
type GallerySwipe = { start: PanZoomPoint; sideways: boolean | null }

/** In a set of images: what a sideways swipe at fit steps to. Null at that end. */
export type MobilePanZoomSwipe = { onPrevious: (() => void) | null; onNext: (() => void) | null }

export type MobilePanZoom = {
  setCanvas: (canvas: HTMLDivElement | null) => void
  handlers: Pick<
    React.HTMLAttributes<HTMLDivElement>,
    'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel'
  >
  /** Rendered pixels per content unit; 1 is actual size. */
  scale: number
  offset: PanZoomPoint | null
}

/** One pointer stream handles pinch, pan, double-tap and gallery swipes, including in Android WebView. */
export function useMobilePanZoom(
  content: PanZoomSize | null,
  upscale: boolean,
  insets?: MobilePanZoomInsets,
  swipe?: MobilePanZoomSwipe | null,
  dismiss?: MobilePanZoomDismiss | null
): MobilePanZoom {
  const [canvas, setCanvas] = useState<HTMLDivElement | null>(null)
  const [viewport, setViewport] = useState<PanZoomSize | null>(null)
  // null is the fitted view, so it follows the screen through rotation.
  const [manualView, setManualView] = useState<PanZoomView | null>(null)
  const pointers = useRef(new Map<number, PanZoomPoint>())
  const pinch = useRef<Pinch | null>(null)
  const tap = useRef<{ start: PanZoomPoint; moved: boolean } | null>(null)
  const lastTap = useRef<Tap | null>(null)
  const swiping = useRef<GallerySwipe | null>(null)
  const [swipeX, setSwipeX] = useState(0)
  const dismissRef = useRef<MobilePanZoomDismiss | null>(dismiss ?? null)
  dismissRef.current = dismiss ?? null
  const dismissSwipe = useRef<ImageViewerSwipe | null>(null)
  // Why a ref: callers pass fresh closures every render, and a step must not rebuild the handlers.
  const swipeRef = useRef(swipe)
  useLayoutEffect(() => {
    swipeRef.current = swipe
  }, [swipe])

  const [viewContent, setViewContent] = useState(content)
  if (viewContent?.width !== content?.width || viewContent?.height !== content?.height) {
    setViewContent(content)
    setManualView(null)
  }

  useEffect(() => {
    if (!canvas) {
      return
    }
    // observe() delivers the initial size, so no synchronous measure is needed.
    const observer = new ResizeObserver(() =>
      setViewport({ width: canvas.clientWidth, height: canvas.clientHeight })
    )
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [canvas])

  const geometry = useMemo<PanZoomGeometry | null>(() => {
    if (!content || !viewport) {
      return null
    }
    let fitScale = getPanZoomFitScale(content, viewport, undefined, upscale)
    if (insets?.topCornerWidth) {
      // A narrow image can extend between the controls. Wider images must fit below them.
      const gap = viewport.width - insets.left - insets.right - 2 * insets.topCornerWidth
      const below = getPanZoomFitScale(content, viewport, 0, upscale, insets)
      fitScale = Math.min(fitScale, Math.max(below, gap / content.width))
    }
    return { content, viewport, fitScale, insets }
  }, [content, viewport, upscale, insets])
  const view = geometry ? containedPanZoomView(manualView, geometry) : null

  const fittedZoom = (manualView?.zoom ?? 1) === 1
  useBackClaim(
    dismiss
      ? () => {
          if (!fittedZoom) {
            setManualView(null)
            return true
          }
          dismissRef.current?.onBack()
          return true
        }
      : fittedZoom
        ? null
        : () => {
            setManualView(null)
            return true
          }
  )

  // A pinch can shrink past fit. Only zoomed-in images need the horizontal drag to pan.
  const swipeable = Boolean(swipe) && (manualView?.zoom ?? 1) <= 1

  const handlers = useMemo(
    () =>
      mobilePanZoomHandlers({
        geometry,
        swipeable,
        fitted: fittedZoom,
        pointers,
        pinch,
        tap,
        lastTap,
        swiping,
        dismissSwipe,
        dismissRef,
        swipeRef,
        setManualView,
        setSwipeX
      }),
    [geometry, swipeable, fittedZoom]
  )

  const scale = geometry && view ? geometry.fitScale * view.zoom : 0
  const offset = geometry && view ? getPanZoomViewOffset(view, geometry.viewport, scale) : null
  const hasNeighbor = Boolean(swipeX < 0 ? swipe?.onNext : swipe?.onPrevious)
  return {
    setCanvas,
    handlers,
    scale,
    offset: offset && {
      x: offset.x + (hasNeighbor ? swipeX : swipeX * SWIPE_END_RESISTANCE),
      y: offset.y
    }
  }
}
