import Animated, { cubicBezier, type CSSTransitionProperties } from 'react-native-reanimated'
import type { MotionCurve } from './sheet-motion-values'

export type TransitionedProperty =
  | 'transform'
  | 'backgroundColor'
  | 'width'
  | 'height'
  | 'maxHeight'
  | 'top'
  | 'opacity'
  | 'filter'

/**
 * A state change eased by a CSS transition on a `MotionView`: Reanimated runs it on the UI
 * thread, and the page (css-transition.web.ts) hands it to the browser as real CSS.
 */
export function cssTransition(
  properties: readonly TransitionedProperty[],
  ms: number,
  curve: MotionCurve,
  /** How far into it the change already is when it starts. */
  passedMs = 0
): CSSTransitionProperties {
  return {
    transitionProperty: [...properties],
    transitionDuration: ms,
    ...(passedMs > 0 && { transitionDelay: -passedMs }),
    transitionTimingFunction: cubicBezier(...curve)
  }
}

/** The view `cssTransition` and `useMotionState` styles go on. */
// Annotated so the emitted declaration names Reanimated's own type, not a path inside React Native.
export const MotionView: typeof Animated.View = Animated.View
