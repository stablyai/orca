import { Easing } from 'react-native-reanimated'

// Motion tokens from the Paper Foundations "Motion" board (Apple HIG, WWDC23 springs, M3, Emil Kowalski).
// 300 ms is the ceiling for any custom timing. Springs move translate and scale only; opacity and
// colour use timing.

export const duration = {
  instant: 0,
  press: 100,
  fast: 150,
  base: 200,
  max: 300
} as const

export const ease = {
  out: Easing.bezier(0.23, 1, 0.32, 1),
  inOut: Easing.bezier(0.77, 0, 0.175, 1),
  linear: Easing.linear
} as const

// CSS forms of the same curves, for the web page and CSS transitions.
export const cssEase = {
  out: 'cubic-bezier(0.23, 1, 0.32, 1)',
  inOut: 'cubic-bezier(0.77, 0, 0.175, 1)',
  linear: 'linear'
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
export const SPINNER_TURN_MS = 500
