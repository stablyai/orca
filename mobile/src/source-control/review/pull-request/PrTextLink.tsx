import type { ReactNode } from 'react'
import { ActivityIndicator, Pressable, Text, type StyleProp, type ViewStyle } from 'react-native'
import { feedback, pressedStyle, spacing, type } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'

// A text action under a comment, e.g. Reply, Resolve or Ask Claude to fix: one colour, like Stage all.
export function PrTextLink({
  label,
  onPress,
  busy = false,
  disabled = false,
  accent = false,
  icon,
  style
}: {
  label: string
  onPress: () => void
  busy?: boolean
  disabled?: boolean
  accent?: boolean
  icon?: ReactNode
  /** The touch box, e.g. a 44 pt target drawn at its text's height. */
  style?: StyleProp<ViewStyle>
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  return (
    <Pressable
      onPress={onPress}
      disabled={busy || disabled}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy, disabled }}
      // react-native-web maps aria-busy but not accessibilityState.busy.
      aria-busy={busy || undefined}
      style={({ pressed }) => [
        styles.link,
        style,
        disabled && styles.linkDisabled,
        pressed && pressedStyle
      ]}
    >
      {busy ? <ActivityIndicator size="small" color={colors.textPrimary} /> : icon}
      <Text style={[styles.linkText, accent && styles.linkAccent]}>{label}</Text>
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  link: { flexDirection: 'row', alignItems: 'center', gap: spacing.xsm },
  linkText: { ...type.buttonCompact, color: colors.textPrimary },
  linkAccent: { color: colors.accentBlue },
  linkDisabled: { opacity: feedback.disabledOpacity }
}))
