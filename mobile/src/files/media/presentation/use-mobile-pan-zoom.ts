import type React from 'react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  MAX_PAN_ZOOM,
  type PanZoomInsets,
  type PanZoomPoint,
  type PanZoomSize,
  getPanZoomFitScale,
  zoomViewAt
} from '#shared/document-preview/pan-zoom-view'
import { COMMIT_VELOCITY } from '../../../components/motion/gesture-release-motion'
import { useBackClaim } from '../../../navigation/use-back-claim'
import { EDGE_GIVE } from './pan-zoom-motion'
import {
  AT_REST,
  containedView,
  draggedBy,
  FITTED,
  type PanZoomPinch,
  pinchedBy,
  pinchOf,
  type PanZoomGeometry,
  placeOf,
  transformOf
} from './pan-zoom-place'
import { usePanZoomMotion } from './use-pan-zoom-motion'

const DOUBLE_TAP_MS = 300
const TAP_SLOP_PX = 10
const DOUBLE_TAP_ZOOM = 2.5
const SWIPE_COMMIT_PX = 56
// A finger that catches a zoom on its last step leaves the image at fit.
const FIT_SLOP = 0.02
const FLICK_PX_PER_MS = COMMIT_VELOCITY.panel / 1000
// The finger's speed is read over its last moves; one that rested before lifting has none.
const VELOCITY_WINDOW_MS = 80

export type MobilePanZoomInsets = PanZoomInsets & { topCornerWidth?: number }

type Tap = { at: number; point: PanZoomPoint }
type Move = { at: number; point: PanZoomPoint }
// `sideways` is null until the drag leaves tap slop and picks an axis.
type Swipe = { start: PanZoomPoint; sideways: boolean | null }

/** The finger as it let go of a swiped image: how far it had moved it (px), and its speed (px/ms). */
export type MobilePanZoomRelease = { x: number; velocity: number }
/** In a set of images: what a sideways swipe at fit steps to. Null at that end. */
export type MobilePanZoomSwipe = {
  onPrevious: ((release: MobilePanZoomRelease) => void) | null
  onNext: ((release: MobilePanZoomRelease) => void) | null
  /** Stops a slide still bringing this image in, and says how far out it was. */
  takeArrival: () => number
}

export type MobilePanZoom = {
  setCanvas: (canvas: HTMLDivElement | null) => void
  /** The element drawn at `image`: an `<img>`, or a box around live content such as a chat visual. */
  setImage: (image: HTMLElement | null) => void
  handlers: Pick<
    React.HTMLAttributes<HTMLDivElement>,
    'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel'
  >
  /** Where the image is drawn: laid out at its fitted size, then moved and zoomed. Null until measured. */
  image: { width: number; height: number; transform: string } | null
}

function geometryOf(
  content: PanZoomSize,
  viewport: PanZoomSize,
  upscale: boolean,
  insets: MobilePanZoomInsets | undefined,
  resizable: boolean
): PanZoomGeometry {
  let fitScale = getPanZoomFitScale(content, viewport, undefined, upscale)
  if (insets?.topCornerWidth) {
    // A narrow image can extend between the controls. Wider images must fit below them.
    const gap = viewport.width - insets.left - insets.right - 2 * insets.topCornerWidth
    const below = getPanZoomFitScale(content, viewport, 0, upscale, insets)
    fitScale = Math.min(fitScale, Math.max(below, gap / content.width))
  }
  return {
    content,
    viewport,
    fitScale,
    insets,
    // Of the document's own size, or of the fit where that is larger.
    maxZoom: resizable ? MAX_PAN_ZOOM / Math.min(1, fitScale) : undefined
  }
}

function speedOf(moves: readonly Move[], liftedAt: number): PanZoomPoint {
  const recent = moves.filter(({ at }) => liftedAt - at < VELOCITY_WINDOW_MS)
  const first = recent[0]
  const last = recent.at(-1)
  const ms = first && last ? last.at - first.at : 0
  return first && last && ms > 0
    ? { x: (last.point.x - first.point.x) / ms, y: (last.point.y - first.point.y) / ms }
    : AT_REST
}

/** One pointer stream handles pinch, pan, double-tap and gallery swipes, including in Android WebView. */
export function useMobilePanZoom(
  content: PanZoomSize | null,
  upscale: boolean,
  insets?: MobilePanZoomInsets,
  swipe?: MobilePanZoomSwipe | null,
  /** False while the image slides away: Back is no longer its own. */
  active = true,
  /** The content is one document whose size can still change: that keeps the reader's place, and the
   *  zoom limit follows the document's own size instead of the fit, which would drop as it grows. */
  resizable = false
): MobilePanZoom {
  const [canvas, setCanvas] = useState<HTMLDivElement | null>(null)
  const [viewport, setViewport] = useState<PanZoomSize | null>(null)
  const pointers = useRef(new Map<number, PanZoomPoint>())
  const moves = useRef<Move[]>([])
  const pinch = useRef<PanZoomPinch | null>(null)
  const tap = useRef<{ start: PanZoomPoint; moved: boolean } | null>(null)
  const lastTap = useRef<Tap | null>(null)
  const swiping = useRef<Swipe | null>(null)
  // Why a ref: callers pass fresh closures every render, and a step must not rebuild the handlers.
  const swipeRef = useRef(swipe)
  useLayoutEffect(() => {
    swipeRef.current = swipe
  }, [swipe])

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

  const geometry = useMemo(
    () => (content && viewport ? geometryOf(content, viewport, upscale, insets, resizable) : null),
    [content, viewport, upscale, insets, resizable]
  )
  const { shown, latest, setImage, motion } = usePanZoomMotion(
    content,
    geometry,
    resizable ? (size, within) => geometryOf(size, within, upscale, insets, resizable) : null
  )

  // While zoomed, Back returns to fit; on iOS this also stops the full-screen back swipe from eating a pan.
  useBackClaim(
    active && geometry && shown.view && shown.view.zoom !== 1
      ? () => {
          motion.zoomTo(null, geometry)
          return true
        }
      : null
  )

  const inSet = Boolean(swipe)

  const handlers = useMemo<MobilePanZoom['handlers']>(() => {
    const local = (event: React.PointerEvent<HTMLDivElement>): PanZoomPoint => {
      const rect = event.currentTarget.getBoundingClientRect()
      return { x: event.clientX - rect.left, y: event.clientY - rect.top }
    }
    const toggleZoom = (point: PanZoomPoint, g: PanZoomGeometry): void => {
      const { view } = latest.current
      // A drag at fit leaves a view at zoom 1; that still counts as fitted, so zoom in from where it sits.
      if (view && view.zoom !== 1) {
        motion.zoomTo(null, g)
        return
      }
      // Prefer actual size when it is a real step up from fit; otherwise a fixed magnification.
      const actual = 1 / g.fitScale
      const nextZoom = actual > 1.5 ? actual : DOUBLE_TAP_ZOOM
      const from = containedView(view, g)
      motion.zoomTo(zoomViewAt({ ...g, view: from, nextZoom, anchor: point, contain: true }), g)
    }
    // A swipe towards a neighbour moves with the finger; at the end of the set it is held back.
    const swipeGive = (dx: number) =>
      (dx < 0 ? swipeRef.current?.onNext : swipeRef.current?.onPrevious) ? 1 : EDGE_GIVE
    const zoomNow = () => latest.current.view?.zoom ?? 1
    // An image let go below fit goes back to it; a drawing may stay small, which is how it reaches actual size.
    const leavesFit = () => zoomNow() > 1 + FIT_SLOP || (upscale && zoomNow() < 1 - FIT_SLOP)
    const settle = (velocity: PanZoomPoint, g: PanZoomGeometry): void => {
      if (zoomNow() === 1 || leavesFit()) {
        motion.glide(velocity, g)
      } else {
        motion.zoomTo(null, g)
      }
    }
    const endSwipe = (moved: number, velocity: number): void => {
      const { view, pull } = latest.current
      const flicked = Math.abs(velocity) >= FLICK_PX_PER_MS
      const push = flicked ? velocity : Math.abs(moved) >= SWIPE_COMMIT_PX ? moved : 0
      if (geometry) {
        motion.springTo(leavesFit() ? view : null, geometry, velocity * swipeGive(pull.x))
      } else {
        motion.show(FITTED)
      }
      // A push back the other way keeps this image, however far out it was.
      if (push * pull.x > 0) {
        const step = pull.x < 0 ? swipeRef.current?.onNext : swipeRef.current?.onPrevious
        step?.({ x: pull.x, velocity })
      }
    }
    const endPointer = (event: React.PointerEvent<HTMLDivElement>): void => {
      if (!pointers.current.delete(event.pointerId)) {
        return
      }
      pinch.current = pointers.current.size === 2 ? pinchOf([...pointers.current.values()]) : null
      const released = event.type === 'pointerup'
      const velocity = released ? speedOf(moves.current, event.timeStamp) : AT_REST
      moves.current = []
      if (pointers.current.size > 0) {
        return
      }
      const swiped = swiping.current
      const tapped = tap.current
      swiping.current = null
      tap.current = null
      const still = released && tapped && !tapped.moved
      if (swiped?.sideways && !still) {
        endSwipe(released && tapped ? local(event).x - tapped.start.x : 0, velocity.x)
        return
      }
      if (!geometry) {
        motion.show(FITTED)
        return
      }
      if (!still) {
        settle(velocity, geometry)
        return
      }
      const now = event.timeStamp
      const previous = lastTap.current
      if (
        previous &&
        now - previous.at < DOUBLE_TAP_MS &&
        Math.hypot(tapped.start.x - previous.point.x, tapped.start.y - previous.point.y) <
          TAP_SLOP_PX * 3
      ) {
        lastTap.current = null
        toggleZoom(tapped.start, geometry)
        return
      }
      lastTap.current = { at: now, point: tapped.start }
      settle(AT_REST, geometry)
    }
    return {
      onPointerDown: (event) => {
        // An image that has not loaded has no geometry, yet must still let the reader swipe away.
        if (!geometry && !inSet) {
          return
        }
        event.currentTarget.setPointerCapture(event.pointerId)
        motion.hold()
        const arriving = swipeRef.current?.takeArrival() ?? 0
        if (arriving !== 0) {
          const { view, pull } = latest.current
          motion.show({ view, pull: { x: pull.x + arriving, y: pull.y } })
        }
        const point = local(event)
        pointers.current.set(event.pointerId, point)
        moves.current = [{ at: event.timeStamp, point }]
        tap.current = pointers.current.size === 1 ? { start: point, moved: false } : null
        pinch.current = pointers.current.size === 2 ? pinchOf([...pointers.current.values()]) : null
        const { x } = latest.current.pull
        // A second finger turns the gesture into a pinch for good. One that catches an image between places goes on with that swipe.
        swiping.current =
          inSet && pointers.current.size === 1 && zoomNow() <= 1 + FIT_SLOP
            ? {
                start: { x: point.x - x / swipeGive(x), y: point.y },
                sideways: Math.abs(x) > 1 ? true : null
              }
            : null
      },
      onPointerMove: (event) => {
        const last = pointers.current.get(event.pointerId)
        if (!last) {
          return
        }
        const point = local(event)
        pointers.current.set(event.pointerId, point)
        if (
          tap.current &&
          Math.hypot(point.x - tap.current.start.x, point.y - tap.current.start.y) > TAP_SLOP_PX
        ) {
          tap.current.moved = true
        }
        const previousPinch = pinch.current
        if (previousPinch && pointers.current.size === 2 && geometry) {
          const next = pinchOf([...pointers.current.values()])
          pinch.current = next
          motion.show(pinchedBy(latest.current, previousPinch, next, geometry))
          return
        }
        if (pointers.current.size !== 1) {
          return
        }
        moves.current = [
          ...moves.current.filter(({ at }) => event.timeStamp - at < VELOCITY_WINDOW_MS),
          { at: event.timeStamp, point }
        ]
        const drag = swiping.current
        if (drag) {
          const dx = point.x - drag.start.x
          const dy = point.y - drag.start.y
          if (drag.sideways === null && Math.hypot(dx, dy) > TAP_SLOP_PX) {
            drag.sideways = Math.abs(dx) > Math.abs(dy)
          }
          if (drag.sideways) {
            motion.show({ view: latest.current.view, pull: { x: dx * swipeGive(dx), y: 0 } })
            return
          }
        }
        if (geometry) {
          const delta = { x: point.x - last.x, y: point.y - last.y }
          motion.show(draggedBy(latest.current, delta, geometry))
        }
      },
      onPointerUp: endPointer,
      onPointerCancel: endPointer
    }
  }, [geometry, inSet, latest, motion, upscale])

  return {
    setCanvas,
    setImage,
    handlers,
    image: geometry && {
      width: geometry.content.width * geometry.fitScale,
      height: geometry.content.height * geometry.fitScale,
      transform: transformOf(placeOf(shown, geometry))
    }
  }
}
