import { StyleSheet } from 'react-native'
import type { CSSAnimationProperties } from 'react-native-reanimated'
import { cubicBezierCss } from '../../components/motion/sheet-motion-values'
import { ease, loop } from './motion-tokens'

// On the page a loop is a CSS animation on a react-native-web View. RNW compiles animationKeyframes
// only from StyleSheet.create, so these must sit in a style array, never be spread.
type Registered = Record<'loop', CSSAnimationProperties>
function registered(style: object): CSSAnimationProperties {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RNW-only style keys, absent from React Native's style types; callers share the native file's type and only place these in a MotionView's style array.
  const sheet = StyleSheet.create({ loop: style } as never) as unknown as Registered
  return sheet.loop
}

export const spinLoop = registered({
  animationKeyframes: [
    { from: { transform: 'rotate(0deg)' }, to: { transform: 'rotate(360deg)' } }
  ],
  animationDuration: `${loop.spin}ms`,
  animationIterationCount: 'infinite',
  animationTimingFunction: 'linear'
})

/** The native file's pulse; registered through StyleSheet.create, so build it at module scope. */
export function createPulseLoop({
  duration = loop.pulse,
  minOpacity = 0.3
}: { duration?: number; minOpacity?: number } = {}): CSSAnimationProperties {
  return registered({
    animationKeyframes: [{ from: { opacity: 1 }, to: { opacity: minOpacity } }],
    animationDuration: `${duration / 2}ms`,
    animationDirection: 'alternate',
    animationIterationCount: 'infinite',
    animationTimingFunction: cubicBezierCss(ease.inOut)
  })
}

export const pulseLoop = createPulseLoop()
