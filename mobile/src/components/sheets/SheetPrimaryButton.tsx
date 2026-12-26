import type { LucideIcon } from 'lucide-react-native'
import { feedback, radii, spacing, type } from '../../theme/mobile-theme'
import { MobilePendingButton } from '../controls/MobilePendingButton'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

type SheetPrimaryButtonProps = {
  label: string
  onPress: () => void
  disabled?: boolean
  busy?: boolean
  testID?: string
  /** Merge keeps desktop's merge green for the one action that lands a pull request. */
  tone?: 'default' | 'merge'
  size?: 'default' | 'compact'
  /** Shares a row with a control attached at its end, so that side is square. */
  attachedEnd?: boolean
  icon?: LucideIcon
  accessibilityLabel?: string
  accessibilityHint?: string
}

/** A sheet's full-width commit at its foot, e.g. "Create worktree". */
export function SheetPrimaryButton({
  label,
  onPress,
  disabled = false,
  busy = false,
  testID,
  tone = 'default',
  size = 'default',
  attachedEnd = false,
  icon: Icon,
  accessibilityLabel,
  accessibilityHint
}: SheetPrimaryButtonProps) {
  const colors = useMobileColors()
  const sheetPrimaryButtonStyles = useThemedStyles(sheetPrimaryButtonStylesSheet)
  const foreground = tone === 'merge' ? colors.onMergeGreen : colors.bgBase
  return (
    <MobilePendingButton
      label={label}
      icon={Icon ? <Icon size={17} color={foreground} strokeWidth={2.2} /> : undefined}
      style={[
        sheetPrimaryButtonStyles.button,
        tone === 'merge' && sheetPrimaryButtonStyles.merge,
        size === 'compact' && sheetPrimaryButtonStyles.compact,
        attachedEnd && sheetPrimaryButtonStyles.attachedEnd
      ]}
      labelStyle={[
        sheetPrimaryButtonStyles.label,
        size === 'compact' && sheetPrimaryButtonStyles.compactLabel,
        { color: foreground }
      ]}
      spinnerColor={foreground}
      pending={busy}
      disabled={disabled}
      onPress={onPress}
      hitSlop={size === 'compact' ? 8 : undefined}
      testID={testID}
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
    />
  )
}

export const sheetPrimaryButtonStylesSheet = themedStyleSheet((colors) => ({
  button: {
    height: 48,
    borderRadius: radii.control,
    backgroundColor: colors.textPrimary,
    flexDirection: 'row',
    gap: spacing.sm,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.lg
  },
  compact: { height: 32, paddingHorizontal: spacing.md },
  compactLabel: type.buttonCompact,
  attachedEnd: { flex: 1, borderTopRightRadius: 0, borderBottomRightRadius: 0 },
  merge: { backgroundColor: colors.mergeGreen },
  pressed: { opacity: feedback.pressedOpacity },
  label: { ...type.button, color: colors.bgBase }
}))
