import type { ReactNode } from 'react'
import { ActivityIndicator, type StyleProp, type ViewStyle } from 'react-native'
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
  const appear = useSpinnerWait(true)
  return (
    <MotionView ref={appear.ref} style={[style, appear.style]}>
      <ActivityIndicator size="small" color={color ?? colors.textSecondary} />
      {children}
    </MotionView>
  )
}
