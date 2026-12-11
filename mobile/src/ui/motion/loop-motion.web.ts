import { StyleSheet } from 'react-native'
import type { CSSAnimationProperties } from 'react-native-reanimated'
import { cubicBezierCss } from '../../components/motion/sheet-motion-values'
import { ease, loop } from './motion-tokens'

// On the page a loop is a CSS animation on a react-native-web View. RNW compiles animationKeyframes
// only from StyleSheet.create, so these must sit in a style array, never be spread.
const loops = {
  spin: {
    animationKeyframes: [
      { from: { transform: 'rotate(0deg)' }, to: { transform: 'rotate(360deg)' } }
    ],
    animationDuration: `${loop.spin}ms`,
    animationIterationCount: 'infinite',
    animationTimingFunction: 'linear'
  },
  pulse: {
    animationKeyframes: [{ from: { opacity: 1 }, to: { opacity: 0.3 } }],
    animationDuration: `${loop.pulse / 2}ms`,
    animationDirection: 'alternate',
    animationIterationCount: 'infinite',
    animationTimingFunction: cubicBezierCss(ease.inOut)
  }
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RNW-only style keys, absent from React Native's style types; callers share the native file's type and only place these in a MotionView's style array.
const styles = StyleSheet.create(loops as never) as unknown as Record<
  keyof typeof loops,
  CSSAnimationProperties
>

export const spinLoop = styles.spin
export const pulseLoop = styles.pulse
