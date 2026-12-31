import {
  Easing,
  cancelAnimation,
  runOnJS,
  withSpring,
  withTiming,
  type SharedValue
} from 'react-native-reanimated'
import type { MotionCurve } from '../motion/sheet-motion-values'
import type { SpringSpec } from '../motion/spring-linear-easing'

/** A curve over a fixed time, or a spring released at `velocity` progress per second. */
export type DrawerProgressSpec =
  | { duration: number; curve: MotionCurve }
  | { spring: SpringSpec; velocity: number }

/** Moves the drawer's progress to `to` from wherever it is; `onDone` runs only if it gets there. */
export function animateDrawerProgress(
  progress: SharedValue<number>,
  to: number,
  spec: DrawerProgressSpec,
  onDone?: () => void
): void {
  'worklet'
  const done = (finished?: boolean) => {
    'worklet'
    if (finished && onDone) {
      runOnJS(onDone)()
    }
  }
  if ('curve' in spec) {
    progress.value = withTiming(
      to,
      { duration: spec.duration, easing: Easing.bezier(...spec.curve) },
      done
    )
    return
  }
  progress.value = withSpring(to, { ...spec.spring, velocity: spec.velocity }, done)
}

export function stopDrawerProgressAnimation(progress: SharedValue<number>): void {
  'worklet'
  cancelAnimation(progress)
}
