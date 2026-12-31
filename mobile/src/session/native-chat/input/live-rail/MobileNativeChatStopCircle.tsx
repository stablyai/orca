import type { ReactNode } from 'react'
import { Square } from 'lucide-react-native'
import { ReadFirst } from '../../../../components/bottom-drawer/ReadFirst'
import { MobilePendingButton } from '../../../../components/controls/MobilePendingButton'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

export const STOP_CIRCLE_SIZE = 32
// A 44 pt target around the 32 pt circle.
const HIT_SLOP = (44 - STOP_CIRCLE_SIZE) / 2

/** A round Stop, drawn as the composer's is (a filled square in a circle), in red: it ends work
 *  that runs on its own. `icon` swaps the square for another action in the same column. */
export function MobileNativeChatStopCircle({
  accessibilityLabel,
  pending,
  onPress,
  icon,
  tone = 'red'
}: {
  accessibilityLabel: string
  pending: boolean
  onPress: () => void
  icon?: ReactNode
  tone?: 'red' | 'neutral'
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const color = tone === 'red' ? colors.statusRed : colors.textSecondary
  return (
    // Keyed: the next one that runs can take this one's place.
    <ReadFirst key={accessibilityLabel}>
      <MobilePendingButton
        label={accessibilityLabel}
        accessibilityLabel={accessibilityLabel}
        iconOnly
        icon={icon ?? <Square size={11} color={color} fill={color} strokeWidth={2.4} />}
        pending={pending}
        onPress={onPress}
        style={[styles.circle, tone === 'red' ? styles.red : styles.neutral]}
        spinnerColor={color}
        hitSlop={HIT_SLOP}
      />
    </ReadFirst>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  circle: {
    width: STOP_CIRCLE_SIZE,
    height: STOP_CIRCLE_SIZE,
    borderRadius: STOP_CIRCLE_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center'
  },
  red: { backgroundColor: `${colors.statusRed}1f` },
  neutral: { backgroundColor: colors.translucentFill }
}))
