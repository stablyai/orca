import type { ReactNode } from 'react'
import { ActivityIndicator, View, type StyleProp, type ViewStyle } from 'react-native'
import { Hourglass } from 'lucide-react-native'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { MotionView } from '../motion/css-transition'
import { useSpinnerWait } from './use-spinner-wait'

/**
 * The spinner for content on its way, in a row or a panel: clear for the first 300 ms, then faded in,
 * with any words beside it. A button's own spinner answers its press, so it stays a plain one.
 */
export function WaitSpinner({
  color,
  style,
  children
}: {
  color?: string
  style?: StyleProp<ViewStyle>
  children?: ReactNode
}): React.JSX.Element {
  const colors = useMobileColors()
  const tint = color ?? colors.textSecondary
  const reducedMotion = useReduceMotion()
  const appear = useSpinnerWait(true)
  return (
    <MotionView ref={appear.ref} style={[style, appear.style]}>
      {reducedMotion ? (
        <View accessibilityRole="progressbar" style={{ alignItems: 'center' }}>
          <Hourglass size={18} color={tint} strokeWidth={2} />
        </View>
      ) : (
        <ActivityIndicator size="small" color={tint} />
      )}
      {children}
    </MotionView>
  )
}
