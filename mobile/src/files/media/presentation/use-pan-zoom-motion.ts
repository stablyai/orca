import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { PanZoomPoint, PanZoomSize, PanZoomView } from '#shared/document-preview/pan-zoom-view'
import { EASE_OUT_CSS } from '../../../components/motion/sheet-motion-values'
import { useReduceMotion } from '../../../platform/accessibility/use-reduced-motion'
import { type AxisMotion, glideAxis, sampleTimes, springAxis } from './pan-zoom-motion'
import {
  AT_REST,
  FITTED,
  type PanZoomGeometry,
  type PanZoomPlace,
  type PanZoomShown,
  placeOf,
  resizedFrom,
  restingRange,
  shownAt,
  transformOf
} from './pan-zoom-place'

const REDUCED_MOTION_ZOOM_FADE = { duration: 150, easing: EASE_OUT_CSS } as const

/** Where the image is, and how it gets from there to rest on its own; a finger can `hold` it at any point. */
export function usePanZoomMotion(
  content: PanZoomSize | null,
  geometry: PanZoomGeometry | null,
  /** The geometry of the size before, for content that keeps the reader's place as its size changes. Null sends a new size to fit. */
  geometryFor: ((content: PanZoomSize, viewport: PanZoomSize) => PanZoomGeometry) | null
) {
  const reducedMotion = useReduceMotion()
  const [shown, setShown] = useState<PanZoomShown>(FITTED)
  // What the next touch starts from; the state above only draws it.
  const latest = useRef(shown)
  const image = useRef<HTMLElement | null>(null)
  const moving = useRef<{ animation: Animation; at: (ms: number) => PanZoomPlace } | null>(null)
  useLayoutEffect(() => {
    latest.current = shown
  }, [shown])

  const [shownContent, setShownContent] = useState(content)
  if (shownContent?.width !== content?.width || shownContent?.height !== content?.height) {
    setShownContent(content)
    setShown(
      geometryFor && shownContent && geometry
        ? resizedFrom(shown, geometryFor(shownContent, geometry.viewport), geometry)
        : FITTED
    )
  }

  // A motion measured for another screen or image would play in the wrong place.
  useLayoutEffect(
    () => () => {
      moving.current?.animation.cancel()
      moving.current = null
    },
    [geometry]
  )

  const motion = useMemo(() => {
    const show = (next: PanZoomShown): void => {
      latest.current = next
      setShown(next)
    }
    /** Stops the image where it is now, for a finger or the next motion to go on from. */
    const hold = (): void => {
      const live = moving.current
      moving.current = null
      if (live && geometry && live.animation.playState !== 'finished') {
        const place = live.at(Number(live.animation.currentTime ?? 0))
        show(shownAt(place, geometry, latest.current.view))
      }
      live?.animation.cancel()
    }
    const play = (
      axes: { x: AxisMotion; y: AxisMotion; zoom: AxisMotion },
      rest: PanZoomShown
    ): void => {
      const node = image.current
      const ms = Math.max(axes.x.ms, axes.y.ms, axes.zoom.ms)
      show(rest)
      if (!node || ms === 0) {
        return
      }
      const places = sampleTimes(ms).map((time) => ({
        x: axes.x.at(time),
        y: axes.y.at(time),
        zoom: axes.zoom.at(time)
      }))
      const frames = places.map((place) => ({ transform: transformOf(place) }))
      // As the browser draws it between two keyframes, so a catch never moves the image.
      const at = (time: number): PanZoomPlace => {
        const step = Math.min(1, time / ms) * (places.length - 1)
        const index = Math.min(Math.floor(step), places.length - 2)
        const [from, to] = [places[index], places[index + 1]]
        const share = step - index
        return {
          x: from.x + (to.x - from.x) * share,
          y: from.y + (to.y - from.y) * share,
          zoom: from.zoom + (to.zoom - from.zoom) * share
        }
      }
      moving.current = { animation: node.animate(frames, ms), at }
    }
    /** Every axis on one curve, so the point under the finger stays under it. */
    const springTo = (view: PanZoomView | null, g: PanZoomGeometry, velocityX = 0): void => {
      const from = placeOf(latest.current, g)
      const rest = { view, pull: AT_REST }
      const to = placeOf(rest, g)
      play(
        {
          x: springAxis(from.x, to.x, velocityX),
          y: springAxis(from.y, to.y),
          zoom: springAxis(from.zoom, to.zoom)
        },
        rest
      )
    }
    return {
      show,
      hold,
      springTo,
      zoomTo: (view: PanZoomView | null, g: PanZoomGeometry): void => {
        hold()
        if (!reducedMotion) {
          springTo(view, g)
          return
        }
        show({ view, pull: AT_REST })
        image.current?.animate([{ opacity: 0 }, { opacity: 1 }], REDUCED_MOTION_ZOOM_FADE)
      },
      /** Lets a panned image run on at the finger's speed. */
      glide: (velocity: PanZoomPoint, g: PanZoomGeometry): void => {
        const from = placeOf(latest.current, g)
        const { min, max } = restingRange(from.zoom, g)
        const x = glideAxis(from.x, velocity.x, min.x, max.x)
        const y = glideAxis(from.y, velocity.y, min.y, max.y)
        play(
          { x, y, zoom: springAxis(from.zoom, from.zoom) },
          shownAt({ zoom: from.zoom, x: x.to, y: y.to }, g, latest.current.view)
        )
      }
    }
  }, [geometry, reducedMotion])

  const setImage = (node: HTMLElement | null): void => {
    image.current = node
  }
  return { shown, latest, setImage, motion }
}
