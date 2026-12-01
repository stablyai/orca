import { useEffect, useEffectEvent } from 'react'
import {
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
  type SharedValue
} from 'react-native-reanimated'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import type { SpringSpec } from './spring-linear-easing'
import {
  EASE_OUT,
  REDUCED_MOTION_DISMISS_FADE_MS,
  REDUCED_MOTION_FADE_MS,
  type MotionCurve
} from './sheet-motion-values'

// Native runs these on Reanimated's UI thread; the page runs the same API on the compositor
// (page-motion.web.ts), where Reanimated is a JS-thread shim.

export type MotionSpec = { duration: number; curve: MotionCurve } | { spring: SpringSpec }
export type MotionState = {
  opacity?: number
  translateX?: number
  translateY?: number
  scale?: number
}

function noRef(): void {}

function animateTo(value: SharedValue<number>, to: number, spec: MotionSpec): void {
  if (value.value === to) {
    // Already there: the plain write still cancels a motion heading elsewhere, and runs no frames.
    value.value = to
    return
  }
  if ('curve' in spec) {
    value.value = withTiming(to, {
      duration: spec.duration,
      easing: Easing.bezier(...spec.curve),
      // The hook already chose the Reduce Motion form; Reanimated must not skip it again.
      reduceMotion: ReduceMotion.Never
    })
    return
  }
  const { velocity = 0, ...spring } = spec.spring
  // Spring velocity is in progress per second toward `to`; Reanimated wants signed units per second.
  value.value = withSpring(to, {
    ...spring,
    velocity: velocity * (to - value.value),
    reduceMotion: ReduceMotion.Never
  })
}

/**
 * Eases a view between states, each from the live value, so a reversal mid-way never jumps.
 * Reduce Motion keeps only the fade (200 ms, 150 ms out) and moves or scales at once.
 * Spread `style` and pass `ref` to the Animated view.
 */
export function useMotionState(
  state: MotionState,
  spec: MotionSpec
): { ref: (node: unknown) => void; style: ReturnType<typeof useAnimatedStyle> } {
  const reduceMotion = useReduceMotion()
  const { opacity = 1, translateX = 0, translateY = 0, scale = 1 } = state
  const o = useSharedValue(opacity)
  const x = useSharedValue(translateX)
  const y = useSharedValue(translateY)
  const s = useSharedValue(scale)
  const currentSpec = useEffectEvent(() => spec)
  useEffect(() => {
    // Moves land at once under Reduce Motion, and while hidden throughout (nothing to watch), so
    // the next entrance starts from the new state.
    if (reduceMotion || (o.value === 0 && opacity === 0)) {
      const fadeMs = opacity === 0 ? REDUCED_MOTION_DISMISS_FADE_MS : REDUCED_MOTION_FADE_MS
      animateTo(o, opacity, { duration: fadeMs, curve: EASE_OUT })
      x.value = translateX
      y.value = translateY
      s.value = scale
      return
    }
    const timing = currentSpec()
    animateTo(o, opacity, timing)
    animateTo(x, translateX, timing)
    animateTo(y, translateY, timing)
    animateTo(s, scale, timing)
  }, [o, x, y, s, opacity, translateX, translateY, scale, reduceMotion])
  const style = useAnimatedStyle(
    () => ({
      opacity: o.value,
      transform: [{ translateX: x.value }, { translateY: y.value }, { scale: s.value }]
    }),
    [o, x, y, s]
  )
  return { ref: noRef, style }
}
