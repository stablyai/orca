import type { ReactNode } from 'react'
import { MobilePendingButton } from '../../components/controls/MobilePendingButton'
import { radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColorScheme, useMobileColors } from '../../theme/use-mobile-color-scheme'

/** Apple's button is black or white only. */
export function appleInk(scheme: 'light' | 'dark'): string {
  return scheme === 'dark' ? '#000000' : '#ffffff'
}

export function AccountButton({
  label,
  icon,
  tone = 'secondary',
  pending,
  disabled,
  onPress
}: {
  label: string
  icon?: ReactNode
  tone?: 'primary' | 'secondary' | 'apple'
  pending?: boolean
  disabled?: boolean
  onPress: () => void
}) {
  const colors = useMobileColors()
  const scheme = useMobileColorScheme()
  const styles = useThemedStyles(stylesSheet)
  const ink =
    tone === 'apple' ? appleInk(scheme) : tone === 'primary' ? colors.bgBase : colors.textPrimary
  return (
    <MobilePendingButton
      label={label}
      numberOfLines={0}
      icon={icon}
      pending={pending}
      disabled={disabled}
      onPress={onPress}
      spinnerColor={ink}
      style={[styles.button, styles[tone]]}
      labelStyle={[styles.label, { color: ink }]}
    />
  )
}

const stylesSheet = themedStyleSheet((colors, scheme) => ({
  button: {
    minHeight: 50,
    borderRadius: radii.control,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm
  },
  primary: { backgroundColor: colors.textPrimary },
  secondary: {
    backgroundColor: colors.bgPanel,
    borderWidth: 1,
    borderColor: colors.floatingCardBorder
  },
  apple: { backgroundColor: scheme === 'dark' ? '#ffffff' : '#000000' },
  label: { ...type.button, fontSize: 16, flexShrink: 1, textAlign: 'center' }
}))
