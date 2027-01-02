import { css, cubicBezier, type CSSAnimationProperties } from 'react-native-reanimated'
import { ease, loop } from './motion-tokens'

// Endless loops for a MotionView's style array (never spread: the page needs the registered style).
// Reanimated CSS animations run them on the UI thread; the page compiles them to real CSS.

/** One clockwise turn per `loop.spin`, linear. Runs under Reduce Motion too: a spinner carries status. */
export const spinLoop: CSSAnimationProperties = {
  animationName: css.keyframes({
    from: { transform: [{ rotate: '0deg' }] },
    to: { transform: [{ rotate: '360deg' }] }
  }),
  animationDuration: loop.spin,
  animationIterationCount: 'infinite',
  animationTimingFunction: 'linear'
}

/** Opacity 1 → `minOpacity` → 1 over `duration`. Build at module scope; callers drop it under Reduce Motion. */
export function createPulseLoop({
  duration = loop.pulse,
  minOpacity = 0.3
}: { duration?: number; minOpacity?: number } = {}): CSSAnimationProperties {
  return {
    animationName: css.keyframes({ from: { opacity: 1 }, to: { opacity: minOpacity } }),
    animationDuration: duration / 2,
    animationDirection: 'alternate',
    animationIterationCount: 'infinite',
    animationTimingFunction: cubicBezier(...ease.inOut)
  }
}

/** Opacity 1 → 0.3 → 1 over `loop.pulse`. Callers drop it under Reduce Motion. */
export const pulseLoop: CSSAnimationProperties = createPulseLoop()
