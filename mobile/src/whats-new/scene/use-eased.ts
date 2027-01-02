import { useEffect } from 'react'
import { Easing, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated'

const SCENE_CURVE = [0.22, 1, 0.36, 1] as const

/** A shared value that eases to `to` whenever it changes; without `moving` it lands at once. */
export function useEased(
  to: number,
  options: { moving: boolean; ms: number; delay?: number; from?: number }
): SharedValue<number> {
  const { moving, ms, delay = 0, from = to } = options
  const value = useSharedValue(moving ? from : to)
  useEffect(() => {
    if (!moving) {
      value.set(to)
      return
    }
    const ease = () =>
      value.set(withTiming(to, { duration: ms, easing: Easing.bezier(...SCENE_CURVE) }))
    if (delay === 0) {
      ease()
      return
    }
    // The page's own Reanimated has no withDelay.
    const timer = setTimeout(ease, delay)
    return () => clearTimeout(timer)
  }, [value, to, moving, ms, delay])
  return value
}
