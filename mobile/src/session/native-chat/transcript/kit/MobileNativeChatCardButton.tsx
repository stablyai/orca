// A card's buttons, the same on every card: filled for the one thing it asks, soft for the rest.
import { useEffect, useState } from 'react'
import { Text } from 'react-native'
import { MobilePendingButton } from '../../../../components/controls/MobilePendingButton'
import { cssTransition, MotionView } from '../../../../components/motion/css-transition'
import { EASE_OUT } from '../../../../components/motion/sheet-motion-values'
import { radii, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { chatMetaType, scaledType } from '../messages/mobile-native-chat-message-styles'
import { CHAT_CARD_BUTTON } from './mobile-native-chat-card-layout'
import { useMobileNativeChatCardPress } from './use-mobile-native-chat-card-press'

export type MobileNativeChatCardAction = {
  label: string
  /** What it means, under the label. */
  detail?: string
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
  /** `bare`: no fill, for the way on beside what it asks. */
  kind?: 'filled' | 'soft' | 'bare'
  /** Splits its row with the button beside it; else it has the row to itself. */
  shares?: boolean
  fontScale?: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const pressLook = useMobileNativeChatCardPress()
  const { shown, swapping } = useSwappedLabel(action.label)
  const ink = {
    filled: colors.composerSurface,
    soft: colors.textPrimary,
    bare: colors.textSecondary
  }[kind]
  return (
    <MobilePendingButton
      label={shown}
      pending={action.pending}
      disabled={action.disabled}
      onPress={action.onPress}
      accessibilityLabel={action.accessibilityLabel ?? action.label}
      accessibilityHint={action.accessibilityHint}
      pressLook={pressLook}
      style={[styles.button, kind !== 'bare' && styles[kind], shares && styles.shares]}
      labelContent={
        <MotionView
          style={[swapping && styles.swapping, cssTransition(['opacity'], SWAP_MS, EASE_OUT)]}
        >
          <Text style={[styles.label, { color: ink }, scaledType(15, fontScale, 5)]}>{shown}</Text>
          {action.detail ? (
            <Text style={[styles.detail, { color: ink }, chatMetaType(fontScale)]}>
              {action.detail}
            </Text>
          ) : null}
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
    paddingVertical: spacing.xsm,
    borderRadius: radii.control,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center'
  },
  // Less side padding, so a short label keeps to one line in half a 320 pt phone's card.
  shares: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minWidth: 0,
    paddingHorizontal: spacing.xsm
  },
  filled: { backgroundColor: colors.textPrimary },
  soft: { backgroundColor: colors.translucentFill },
  label: { fontWeight: '600', textAlign: 'center' },
  detail: { marginTop: spacing.xxs, textAlign: 'center', opacity: 0.7 },
  swapping: { opacity: 0 }
}))
