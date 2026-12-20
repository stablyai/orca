// A card's one fix: a compact filled button, the same on every status and notice card.
import type { LucideIcon } from 'lucide-react-native'
import { MobilePendingButton } from '../../../../components/controls/MobilePendingButton'
import { radii, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

export type MobileNativeChatCardAction = {
  label: string
  icon?: LucideIcon
  onPress: () => void
  pending?: boolean
  disabled?: boolean
  accessibilityHint?: string
}

export function MobileNativeChatCardButton({
  action
}: {
  action: MobileNativeChatCardAction
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const Icon = action.icon
  return (
    <MobilePendingButton
      label={action.label}
      pending={action.pending}
      disabled={action.disabled}
      onPress={action.onPress}
      accessibilityHint={action.accessibilityHint}
      icon={Icon ? <Icon size={14} strokeWidth={2.4} color={colors.textPrimary} /> : undefined}
      style={styles.button}
      labelStyle={styles.label}
      spinnerColor={colors.textPrimary}
      hitSlop={6}
    />
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  button: {
    height: 32,
    paddingHorizontal: 14,
    borderRadius: radii.control,
    backgroundColor: colors.translucentFill,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xsm
  },
  label: { color: colors.textPrimary, fontSize: 14, fontWeight: '600' }
}))
