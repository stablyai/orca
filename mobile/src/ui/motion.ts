import { EASE_OUT, type MotionCurve } from '../components/motion/sheet-motion-values'

// Motion tokens from the Paper Foundations "Motion" board (Apple HIG, WWDC23 springs, M3, Emil Kowalski).
// 300 ms is the ceiling for any custom timing. Springs move translate and scale only; opacity and
// colour use timing. Curves are bezier tuples so this module never pulls Reanimated onto the page.

export const duration = {
  instant: 0,
  press: 100,
  fast: 150,
  base: 200,
  max: 300
} as const

const EASE_IN_OUT: MotionCurve = [0.77, 0, 0.175, 1]

export const ease = {
  out: EASE_OUT,
  inOut: EASE_IN_OUT
} as const

// Apple duration/bounce converted with k = (2π/d)², c = (1 − b)·4π/d, mass 1.
export const spring = {
  quick: { mass: 1, stiffness: 631.7, damping: 50.27 },
  default: { mass: 1, stiffness: 322.3, damping: 35.9 },
  gentle: { mass: 1, stiffness: 157.9, damping: 25.13 },
  // After a drag or fling: always pass the gesture's release velocity.
  release: { mass: 1, stiffness: 322.3, damping: 28.72 }
} as const

export const PRESS_SCALE = 0.97
// The drawn pressed state of a filled button.
export const PRESS_OPACITY = 0.85
export const SPINNER_TURN_MS = 500
