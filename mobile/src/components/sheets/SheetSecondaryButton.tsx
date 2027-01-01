import type { LucideIcon } from 'lucide-react-native'
import { type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { MobilePendingButton } from '../controls/MobilePendingButton'
import { sheetPrimaryButtonStylesSheet } from './SheetPrimaryButton'
import { ControlSwap } from '../motion/ControlSwap'

/** The quiet choice under a SheetPrimaryButton, e.g. "Paste code" under "Scan code", or Cancel. */
export function SheetSecondaryButton({
  label,
  onPress,
  disabled = false,
  busy = false,
  icon: Icon,
  iconColor,
  accessibilityLabel
}: {
  label: string
  onPress: () => void
  disabled?: boolean
  busy?: boolean
  icon?: LucideIcon
  /** A state the icon shows, such as a copy's green check. */
  iconColor?: string
  accessibilityLabel?: string
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const sheetPrimaryButtonStyles = useThemedStyles(sheetPrimaryButtonStylesSheet)
  return (
    <MobilePendingButton
      label={label}
      icon={
        Icon ? (
          <ControlSwap swapKey={Icon.displayName ?? ''} icon>
            <Icon size={17} color={iconColor ?? colors.textSecondary} strokeWidth={2} />
          </ControlSwap>
        ) : undefined
      }
      style={[sheetPrimaryButtonStyles.button, styles.button]}
      labelStyle={styles.label}
      spinnerColor={colors.textSecondary}
      pending={busy}
      disabled={disabled}
      onPress={onPress}
      accessibilityLabel={accessibilityLabel}
    />
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  button: { height: 44, backgroundColor: 'transparent', boxShadow: 'none' },
  label: { ...type.button, color: colors.textSecondary }
}))
