import type { ComponentType } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ChevronDown } from 'lucide-react-native'
import { feedback, radii, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

type IconProps = { size?: number; color?: string; strokeWidth?: number }

type FilterChipProps = {
  label: string
  onPress: () => void
  /** A filter is applied, or the chip is the picked option. */
  active?: boolean
  icon?: ComponentType<IconProps>
  /** Draws a chevron: the chip opens a menu or sheet. */
  menu?: boolean
  disabled?: boolean
  accessibilityLabel?: string
  /** 'answer': one of a row's answers, at its own width in primary text; 'quiet': its last, quieter
   *  one (Other…, Deny), text alone. */
  variant?: 'filter' | 'answer' | 'quiet'
}

// A 32 pt pill inside a 44 pt touch box, for filters, scopes and menu triggers in a toolbar row.
// Chips share a row's spare width when they fit; once the row scrolls they keep their own size.
export function FilterChip({
  label,
  onPress,
  active = false,
  icon: Icon,
  menu = false,
  disabled = false,
  accessibilityLabel,
  variant = 'filter'
}: FilterChipProps) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const color = active || variant === 'answer' ? colors.textPrimary : colors.textSecondary
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled, selected: active }}
      style={[styles.touch, variant !== 'filter' && styles.fit, disabled && styles.disabled]}
    >
      {({ pressed }) => (
        <View
          style={[
            styles.chip,
            Icon && styles.withIcon,
            menu && styles.withMenu,
            active && styles.active,
            variant === 'answer' && styles.answer,
            variant === 'quiet' && styles.quiet,
            pressed && styles.pressed
          ]}
        >
          {Icon ? <Icon size={15} color={color} strokeWidth={2.2} /> : null}
          <Text style={[styles.label, { color }]} numberOfLines={1}>
            {label}
          </Text>
          {menu ? <ChevronDown size={14} color={colors.textMuted} strokeWidth={2.2} /> : null}
        </View>
      )}
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  touch: {
    flexGrow: 1,
    minHeight: 44,
    justifyContent: 'center'
  },
  fit: {
    flexGrow: 0
  },
  disabled: {
    opacity: feedback.disabledOpacity
  },
  chip: {
    height: 32,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: 'transparent',
    backgroundColor: colors.bgRaised
  },
  withIcon: {
    paddingLeft: spacing.sm
  },
  withMenu: {
    paddingRight: spacing.sm
  },
  active: {
    borderColor: colors.textSecondary
  },
  // On a grouped row, where bgRaised matches the group in dark.
  answer: {
    backgroundColor: colors.translucentFill
  },
  // Text alone, lined up with the row's title when it leads.
  quiet: {
    backgroundColor: 'transparent',
    paddingHorizontal: 0
  },
  pressed: {
    opacity: feedback.pressedOpacity
  },
  label: {
    fontSize: 14,
    fontWeight: '500'
  }
}))
