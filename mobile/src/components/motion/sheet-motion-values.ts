// The app's motion as plain numbers, free of any animation library, so Animated, Reanimated and
// page (WAAPI) callers, and their test mocks, share one source. Page push lives in push-motion.ts,
// role durations in motion-roles.ts, drag release rules in gesture-release-motion.ts.
// No ease-in and no library default curves anywhere: those start slow, at the moment people watch.
export { CONTENT_RESIZE_MS, REDUCED_MOTION_FADE_MS, SHEET_CURVE } from './content-resize-motion'

export type MotionCurve = readonly [number, number, number, number]

/** Strong ease-out: entrances, exits, press, menus, toasts, fades. */
export const EASE_OUT = [0.23, 1, 0.32, 1] as const

export function cubicBezierCss(curve: MotionCurve): string {
  return `cubic-bezier(${curve.join(', ')})`
}
export const EASE_OUT_CSS = cubicBezierCss(EASE_OUT)

export const SHEET_PRESENT_MS = 480
export const SHEET_DISMISS_MS = 300

/**
 * Critically damped, so a released sheet, row or panel settles without a bounce. Reanimated 4
 * defaults mass to 4, which turned the old `{ damping, stiffness }` pair into a wobble. Pass the
 * release velocity with it.
 */
export const SETTLE_SPRING = { dampingRatio: 1, duration: 350 } as const

export const REDUCED_MOTION_DISMISS_FADE_MS = 150

// A second tap this soon after the first is the same double tap.
export const SECOND_TAP_MS = 400
// A finger on its way to one of several buttons that look the same is slower to notice that another came there.
export const ALIKE_TAP_MS = 600
