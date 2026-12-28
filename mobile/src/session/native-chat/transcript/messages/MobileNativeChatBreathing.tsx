import type { ReactNode } from 'react'
import { Animated, type StyleProp, type ViewStyle } from 'react-native'
import { useWorkingPulse } from '../../../../components/motion/use-working-motion'
import { useReduceMotion } from '../../../../platform/accessibility/use-reduced-motion'

/** What the agent is doing now: its glyph and words breathe instead of a spinner turning beside
 *  them. Reduce Motion holds them still. */
export function MobileNativeChatBreathing({
  active,
  style,
  children
}: {
  active: boolean
  style?: StyleProp<ViewStyle>
  children: ReactNode
}): React.JSX.Element {
  const reducedMotion = useReduceMotion()
  const pulse = useWorkingPulse(active && !reducedMotion)
  return (
    <Animated.View ref={pulse.ref} style={[style, pulse.style]}>
      {children}
    </Animated.View>
  )
}
