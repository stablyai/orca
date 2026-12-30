import { StyleSheet } from 'react-native'
import type { CSSAnimationProperties } from 'react-native-reanimated'
import { cubicBezierCss, EASE_IN_OUT } from './sheet-motion-values'

// React Native Web compiles animationKeyframes only from StyleSheet.create.
export function createPulseLoop({
  duration,
  minOpacity
}: {
  duration: number
  minOpacity: number
}): CSSAnimationProperties {
  const style = {
    animationKeyframes: [{ from: { opacity: 1 }, to: { opacity: minOpacity } }],
    animationDuration: `${duration / 2}ms`,
    animationDirection: 'alternate',
    animationIterationCount: 'infinite',
    animationTimingFunction: cubicBezierCss(EASE_IN_OUT)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RNW-only style keys, absent from React Native's style types; callers share the native file's type and only place these in a MotionView's style array.
  const sheet = StyleSheet.create({ loop: style } as never) as unknown as Record<
    'loop',
    CSSAnimationProperties
  >
  return sheet.loop
}
