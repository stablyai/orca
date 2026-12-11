// Motion, copied from the Paper Motion board. Only transform and opacity animate; navigation,
// sheets, tab bars, switches and context menus use the system's own motion.
import type { MotionSpec } from '../../components/motion/page-motion'
import type { MotionCurve } from '../../components/motion/sheet-motion-values'
import type { SpringSpec } from '../../components/motion/spring-linear-easing'

// withTiming, in ms. 300 is the ceiling for any custom timing, never a target.
export const duration = {
  instant: 0,
  press: 100,
  fast: 150,
  base: 200,
  max: 300
} as const

// Endless loops, in ms: a spinner's turn and a skeleton's full pulse (there and back).
export const loop = {
  spin: 500,
  pulse: 3000
} as const

// Cubic-bezier control points, for Easing.bezier(...curve) natively and cubic-bezier() on pages.
// No ease-in: it starts slow, at the moment people watch.
export const ease = {
  out: [0.23, 1, 0.32, 1],
  inOut: [0.77, 0, 0.175, 1],
  linear: [0, 0, 1, 1]
} as const satisfies Record<string, MotionCurve>

// withSpring at mass 1, k and c as the board draws them (Apple duration / bounce, WWDC23 conversion).
// Springs move translate and scale only. Add overshootClamping at a hard edge; pass the release
// velocity to `release`.
export const spring = {
  quick: { stiffness: 631.7, damping: 50.27, mass: 1 },
  default: { stiffness: 322.3, damping: 35.9, mass: 1 },
  gentle: { stiffness: 157.9, damping: 25.13, mass: 1 },
  release: { stiffness: 322.3, damping: 28.72, mass: 1 }
} as const satisfies Record<string, SpringSpec>

export type SpringName = keyof typeof spring

/** Reduce Motion: slides and scales become this crossfade (run it with ReduceMotion.Never). */
export const reducedCrossfade = {
  duration: duration.fast,
  curve: ease.out
} as const satisfies MotionSpec

/**
 * Reduce Motion: springs lose their bounce, so `release` settles as `default`. Run it with
 * ReduceMotion.Never, or Reanimated skips the spring altogether.
 */
export function springFor(name: SpringName, reduceMotion: boolean): SpringSpec {
  'worklet'
  return spring[reduceMotion && name === 'release' ? 'default' : name]
}
