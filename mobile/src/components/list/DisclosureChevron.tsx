import { useEffect, useRef, type ReactNode } from 'react'
import { Animated, Easing, Platform } from 'react-native'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { CONTENT_RESIZE_MS, SHEET_CURVE } from '../motion/content-resize-motion'

/** Turns its chevron with the AutoHeight it discloses: same curve, same duration. */
export function DisclosureChevron({
  expanded,
  collapsedDeg,
  expandedDeg,
  children
}: {
  expanded: boolean
  collapsedDeg: number
  expandedDeg: number
  children: ReactNode
}) {
  const reducedMotion = useReduceMotion()
  const turnRef = useRef<Animated.Value | null>(null)
  // Where the chevron rests (NaN once a turn is cut short), so a mount or an unchanged prop runs no frames.
  const restingAt = useRef(expanded ? 1 : 0)
  if (turnRef.current === null) {
    turnRef.current = new Animated.Value(restingAt.current)
  }
  const turn = turnRef.current
  useEffect(() => {
    const target = expanded ? 1 : 0
    if (target === restingAt.current) {
      return
    }
    restingAt.current = target
    if (reducedMotion) {
      turn.setValue(target)
      return
    }
    const animation = Animated.timing(turn, {
      toValue: target,
      duration: CONTENT_RESIZE_MS,
      easing: Easing.bezier(...SHEET_CURVE),
      useNativeDriver: Platform.OS !== 'web'
    })
    animation.start()
    return () => {
      animation.stop()
      restingAt.current = Number.NaN
    }
  }, [expanded, reducedMotion, turn])
  const rotate = turn.interpolate({
    inputRange: [0, 1],
    outputRange: [`${collapsedDeg}deg`, `${expandedDeg}deg`]
  })
  return <Animated.View style={{ transform: [{ rotate }] }}>{children}</Animated.View>
}
