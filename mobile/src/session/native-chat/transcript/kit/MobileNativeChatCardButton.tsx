// A card's buttons, the same on every card: filled for the one thing it asks, soft for the rest.
import { useEffect, useState } from 'react'
import { Text } from 'react-native'
import { MobilePendingButton } from '../../../../components/controls/MobilePendingButton'
import { cssTransition, MotionView } from '../../../../components/motion/css-transition'
import { EASE_OUT } from '../../../../components/motion/sheet-motion-values'
import { radii, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { scaledType } from '../messages/mobile-native-chat-message-styles'
import { CHAT_CARD_BUTTON } from './mobile-native-chat-card-layout'
import { useMobileNativeChatCardPress } from './use-mobile-native-chat-card-press'

export type MobileNativeChatCardAction = {
  label: string
  onPress: () => void
  /** Waits on the host: the button shows a spinner. */
  pending?: boolean
  disabled?: boolean
  accessibilityLabel?: string
  accessibilityHint?: string
}

const SWAP_MS = 130

/** A button whose words change ("Copied") fades from one to the other. */
function useSwappedLabel(label: string): { shown: string; swapping: boolean } {
  const [shown, setShown] = useState(label)
  const swapping = shown !== label
  useEffect(() => {
    if (!swapping) {
      return
    }
    const timer = setTimeout(() => setShown(label), SWAP_MS)
    return () => clearTimeout(timer)
  }, [label, swapping])
  return { shown, swapping }
}

export function MobileNativeChatCardButton({
  action,
  kind = 'soft',
  shares = true,
  fontScale = 1
}: {
  action: MobileNativeChatCardAction
  kind?: 'filled' | 'soft'
  /** Splits its row with the buttons beside it; else it is as wide as its words. */
  shares?: boolean
  fontScale?: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const pressLook = useMobileNativeChatCardPress()
  const { shown, swapping } = useSwappedLabel(action.label)
  const ink = kind === 'filled' ? colors.composerSurface : colors.textPrimary
  return (
    <MobilePendingButton
      label={shown}
      pending={action.pending}
      disabled={action.disabled}
      onPress={action.onPress}
      accessibilityLabel={action.accessibilityLabel ?? action.label}
      accessibilityHint={action.accessibilityHint}
      pressLook={pressLook}
      style={[
        styles.button,
        kind === 'filled' ? styles.filled : styles.soft,
        shares && styles.shares
      ]}
      labelContent={
        <MotionView
          style={[swapping && styles.swapping, cssTransition(['opacity'], SWAP_MS, EASE_OUT)]}
        >
          <Text
            numberOfLines={1}
            style={[styles.label, { color: ink }, scaledType(15, fontScale, 5)]}
          >
            {shown}
          </Text>
        </MotionView>
      }
      spinnerColor={ink}
    />
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  button: {
    minHeight: CHAT_CARD_BUTTON,
    paddingHorizontal: spacing.md,
    borderRadius: radii.control,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center'
  },
  shares: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 },
  filled: { backgroundColor: colors.textPrimary },
  soft: { backgroundColor: colors.translucentFill },
  label: { fontWeight: '600', textAlign: 'center' },
  swapping: { opacity: 0 }
}))
