import { useLayoutEffect, useRef, useState } from 'react'
import type { PanZoomSize } from '../../../../../src/shared/document-preview/pan-zoom-view'
import { EASE_OUT_CSS } from '../../../components/motion/sheet-motion-values'
import { useReduceMotion } from '../../../platform/accessibility/use-reduced-motion'
import { type AxisMotion, motionFrames, springAxis } from './pan-zoom-motion'
import type { MobilePanZoomRelease } from './use-mobile-pan-zoom'

const REDUCED_MOTION_STEP_FADE = { duration: 150, easing: EASE_OUT_CSS } as const

type Picture = { uri: string | null; label: string; size?: PanZoomSize | null; upscale?: boolean }
type Step = {
  /** The occurrence the step left. */
  of: number
  picture: Picture
  direction: 1 | -1
  release: MobilePanZoomRelease
}

/** Slides the next image of a set in as the last one leaves, both going on at the finger's speed. */
export function useViewerStep(shown: number, picture: Picture) {
  const reducedMotion = useReduceMotion()
  const pane = useRef<HTMLDivElement>(null)
  const leavingPane = useRef<HTMLDivElement>(null)
  const [last, setLast] = useState<Step | null>(null)
  // The caller answers a step with another occurrence; until then nothing leaves.
  const leaving = last !== null && last.of !== shown ? last : null

  useLayoutEffect(() => {
    const [into, out] = [pane.current, leavingPane.current]
    if (!leaving || !into || !out) {
      return undefined
    }
    const { direction, release } = leaving
    const width = into.clientWidth
    // A step taken mid-slide goes on from where the image is.
    const start =
      out.getBoundingClientRect().left - (out.parentElement?.getBoundingClientRect().left ?? 0)
    for (const running of out.getAnimations()) {
      running.cancel()
    }
    const slide = (axis: AxisMotion) =>
      motionFrames(axis.ms, (ms) => `translateX(${axis.at(ms)}px)`)
    const arriving = springAxis(start + release.x + direction * width, 0, release.velocity)
    // The leaving image brings its own pull and speed back to rest, so its pane adds only the way out.
    const going = springAxis(start, -direction * width)
    into.animate(
      reducedMotion ? [{ opacity: 0 }, { opacity: 1 }] : slide(arriving),
      reducedMotion ? REDUCED_MOTION_STEP_FADE : arriving.ms
    )
    // Held at its end: the pane goes a render after its motion does.
    const leave = out.animate(reducedMotion ? [{ opacity: 1 }, { opacity: 0 }] : slide(going), {
      ...(reducedMotion ? REDUCED_MOTION_STEP_FADE : { duration: going.ms }),
      fill: 'forwards'
    })
    const done = () => setLast((current) => (current === leaving ? null : current))
    leave.onfinish = done
    return () => {
      leave.onfinish = null
    }
  }, [leaving, reducedMotion])

  const step =
    (direction: 'previous' | 'next', go: () => void) =>
    (release: MobilePanZoomRelease = { x: 0, velocity: 0 }) => {
      setLast({ of: shown, picture, direction: direction === 'next' ? 1 : -1, release })
      go()
    }
  return { leaving, pane, leavingPane, step }
}
