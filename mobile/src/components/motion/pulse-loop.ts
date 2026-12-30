import { css, cubicBezier, type CSSAnimationProperties } from 'react-native-reanimated'
import { EASE_IN_OUT } from './sheet-motion-values'

/**
 * Opacity 1 → `minOpacity` → 1 over `duration`, endlessly, on the UI thread. Build at module scope and
 * put it in a MotionView's style array: the page needs the registered style, so never spread it.
 */
export function createPulseLoop({
  duration,
  minOpacity
}: {
  duration: number
  minOpacity: number
}): CSSAnimationProperties {
  return {
    animationName: css.keyframes({ from: { opacity: 1 }, to: { opacity: minOpacity } }),
    animationDuration: duration / 2,
    animationDirection: 'alternate',
    animationIterationCount: 'infinite',
    animationTimingFunction: cubicBezier(...EASE_IN_OUT)
  }
}
