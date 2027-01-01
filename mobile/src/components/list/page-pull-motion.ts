import { readReduceMotion } from '../../platform/accessibility/use-reduced-motion.web'
import { spacing } from '../../theme/mobile-theme'
import { RUBBER_BAND } from '../motion/gesture-release-motion'
import { pageMotionTiming } from '../motion/page-motion.web'
import {
  EASE_OUT_CSS,
  REDUCED_MOTION_DISMISS_FADE_MS,
  SETTLE_SPRING
} from '../motion/sheet-motion-values'

// The page pull's geometry and compositor motion: how far the list follows the finger, where the
// spinner rides, and the spring that settles both.

export const PULL_SPINNER_SIZE = 20
/** The band a refresh holds open: the spinner with 16 above and below. */
export const PULL_HOLD = PULL_SPINNER_SIZE + spacing.lg * 2
/** How far the list must be drawn (after the rubber band) for a release to refresh. */
export const PULL_THRESHOLD = 64
// LoadingSpinner's turn (desktop's one-second spinner) and its 270 degree ring.
const SPIN_MS = 1000
export const RING_DEG = 270
const MAX_RELEASE_SPEED = 3000

// iOS's rubber band, as SwipeRowActions draws it: the further the pull, the less the list follows.
export function band(raw: number, extent: number): number {
  const c = RUBBER_BAND.edge
  return (raw * extent * c) / (extent + c * raw)
}

/** The finger travel that draws the list `offset` down; the band never reaches `extent`. */
export function unband(offset: number, extent: number): number {
  const c = RUBBER_BAND.edge
  return (offset * extent) / (c * (extent - Math.min(offset, extent - 1)))
}

export function indicatorY(offset: number): number {
  // Rides in on the list's top edge, then stays centred in the gap.
  return offset <= PULL_HOLD ? offset - PULL_HOLD : (offset - PULL_HOLD) / 2
}

export const translate = (y: number) => `translate3d(0px, ${y}px, 0px)`

/** Where a settle in flight has drawn `node`, so a new touch catches it mid-way. */
export function liveOffset(node: HTMLElement): number {
  return new DOMMatrixReadOnly(getComputedStyle(node).transform).m42
}

/**
 * Springs the list and spinner from `from` to `to` (already written inline) on the compositor.
 * Reduce Motion moves at once and keeps only the spinner's fade.
 */
export function settleMotions(
  scroller: HTMLElement,
  indicator: HTMLElement,
  move: { from: number; to: number; fromOpacity: string; speed: number }
): Animation[] {
  const { from, to, fromOpacity, speed } = move
  if (readReduceMotion()) {
    return to === 0
      ? [
          // Fades where it was: the end state already sits outside the clip.
          indicator.animate(
            [
              { transform: translate(indicatorY(from)), opacity: fromOpacity },
              { transform: translate(indicatorY(from)), opacity: 0 }
            ],
            {
              duration: REDUCED_MOTION_DISMISS_FADE_MS,
              easing: EASE_OUT_CSS,
              fill: 'both'
            }
          )
        ]
      : []
  }
  const capped = Math.max(-MAX_RELEASE_SPEED, Math.min(MAX_RELEASE_SPEED, speed))
  // Spring velocity is progress per second toward `to`.
  const timing = pageMotionTiming({ spring: { ...SETTLE_SPRING, velocity: capped / (to - from) } })
  const options = { ...timing, fill: 'both' } as const
  return [
    scroller.animate([{ transform: translate(from) }, { transform: translate(to) }], options),
    indicator.animate(
      [
        { transform: translate(indicatorY(from)), opacity: fromOpacity },
        { transform: translate(indicatorY(to)), opacity: indicator.style.opacity }
      ],
      options
    )
  ]
}

/** Turns the ring from wherever the pull left it. */
export function spinGlyph(glyph: HTMLElement): Animation {
  const from = new DOMMatrixReadOnly(getComputedStyle(glyph).transform)
  const angle = (Math.atan2(from.b, from.a) * 180) / Math.PI
  return glyph.animate(
    [{ transform: `rotate(${angle}deg)` }, { transform: `rotate(${angle + 360}deg)` }],
    { duration: SPIN_MS, iterations: Infinity, easing: 'linear' }
  )
}
