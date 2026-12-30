import { useLayoutEffect, useRef, useState } from 'react'
import type { PanZoomSize } from '../../../../../src/shared/document-preview/pan-zoom-view'
import { EASE_OUT_CSS } from '../../../components/motion/sheet-motion-values'
import { useReduceMotion } from '../../../platform/accessibility/use-reduced-motion'
import { type AxisMotion, sampleTimes, springAxis } from './pan-zoom-motion'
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

function slidOutBy(image: HTMLElement): number {
  return (
    image.getBoundingClientRect().left - (image.parentElement?.getBoundingClientRect().left ?? 0)
  )
}

/** Slides the next image of a set in as the last one leaves, both going on at the finger's speed. */
export function useViewerStep(shown: number, picture: Picture) {
  const reducedMotion = useReduceMotion()
  const image = useRef<HTMLDivElement>(null)
  const leavingImage = useRef<HTMLDivElement>(null)
  const arriving = useRef<Animation | null>(null)
  const [last, setLast] = useState<Step | null>(null)
  // The caller answers a step with another occurrence; until then nothing leaves.
  const leaving = last !== null && last.of !== shown ? last : null

  useLayoutEffect(() => {
    const [into, out] = [image.current, leavingImage.current]
    if (!leaving || !into || !out) {
      return undefined
    }
    const { direction, release } = leaving
    const width = into.clientWidth
    // A step taken mid-slide goes on from where the image is.
    const start = slidOutBy(out)
    for (const running of out.getAnimations()) {
      running.cancel()
    }
    const slide = (axis: AxisMotion) =>
      sampleTimes(axis.ms).map((ms) => ({ transform: `translateX(${axis.at(ms)}px)` }))
    const coming = springAxis(start + release.x + direction * width, 0, release.velocity)
    // The leaving image brings its own pull and speed back to rest, so its slide adds only the way out.
    const going = springAxis(start, -direction * width)
    const arrival = into.animate(
      reducedMotion ? [{ opacity: 0 }, { opacity: 1 }] : slide(coming),
      reducedMotion ? REDUCED_MOTION_STEP_FADE : coming.ms
    )
    arriving.current = reducedMotion ? null : arrival
    // Held at its end: it is taken down a render after its motion ends.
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
  /** A finger caught the image on its way in: stops it there and says how far out that is. */
  const takeArrival = (): number => {
    const slide = arriving.current
    arriving.current = null
    if (!image.current || slide?.playState !== 'running') {
      return 0
    }
    const out = slidOutBy(image.current)
    slide.cancel()
    return out
  }
  return { leaving, image, leavingImage, step, takeArrival }
}
