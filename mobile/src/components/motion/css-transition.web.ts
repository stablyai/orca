import { View } from 'react-native'
import type { CSSTransitionProperties } from 'react-native-reanimated'
import { cubicBezierCss, type MotionCurve } from './sheet-motion-values'
import type { TransitionedProperty } from './css-transition'

// On the page a transition is plain CSS on a react-native-web View, so shared primitives (state
// views, toasts, menus) don't pull Reanimated into every page that draws one.

const CSS_PROPERTY: Record<TransitionedProperty, string> = {
  transform: 'transform',
  backgroundColor: 'background-color',
  width: 'width',
  height: 'height',
  maxHeight: 'max-height',
  top: 'top',
  opacity: 'opacity',
  filter: 'filter'
}

export function cssTransition(
  properties: readonly TransitionedProperty[],
  ms: number,
  curve: MotionCurve,
  passedMs = 0
): CSSTransitionProperties {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: react-native-web passes these through as CSS strings; callers share the native file's type and only spread the result into a MotionView style.
  return {
    transitionProperty: properties.map((property) => CSS_PROPERTY[property]).join(', '),
    transitionDuration: `${ms}ms`,
    ...(passedMs > 0 && { transitionDelay: `${-passedMs}ms` }),
    transitionTimingFunction: cubicBezierCss(curve)
  } as unknown as CSSTransitionProperties
}

export const MotionView = View
