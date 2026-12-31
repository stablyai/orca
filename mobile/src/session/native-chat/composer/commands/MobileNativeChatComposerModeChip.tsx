import type { ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { X, type LucideIcon } from 'lucide-react-native'
import { radii, spacing, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import {
  COMPOSER_CONTROL_HIT_SLOP,
  COMPOSER_CONTROL_SIZE,
  composerInputStylesSheet
} from '../../../../components/composer-input/composer-input-styles'

/** Touch has no hover, so the exit affordance always shows. */
export function MobileNativeChatComposerModeChip({
  icon: Icon,
  label,
  exitLabel,
  testID,
  disabled = false,
  onExit
}: {
  icon: LucideIcon
  label: string
  exitLabel: string
  testID: string
  disabled?: boolean
  onExit: () => void
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const composerInputStyles = useThemedStyles(composerInputStylesSheet)
  const pill = (text: ReactNode): React.JSX.Element => (
    <View style={styles.pill}>
      <Icon size={15} color={colors.textPrimary} strokeWidth={2} />
      {text}
      <X size={14} color={colors.textMuted} strokeWidth={2} />
    </View>
  )
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={exitLabel}
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={COMPOSER_CONTROL_HIT_SLOP}
      style={({ pressed }) => [
        styles.chip,
        disabled && composerInputStyles.disabled,
        pressed && composerInputStyles.pressed
      ]}
      onPress={onExit}
      // Only the pill on show takes a press, not the empty room beside it.
      pointerEvents="box-none"
      testID={testID}
    >
      <View style={styles.iconOnly} pointerEvents="box-none">
        {pill(null)}
      </View>
      {pill(<Text style={styles.label}>{label}</Text>)}
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  // Takes the room the model pill leaves. A labelled pill that does not fit wraps out of sight.
  chip: {
    height: COMPOSER_CONTROL_SIZE,
    flexDirection: 'row',
    flexWrap: 'wrap',
    overflow: 'hidden',
    flexGrow: 1,
    flexBasis: 49,
    maxWidth: 'max-content'
  },
  // Grows into the space the labelled pill leaves: none while that one fits.
  iconOnly: { width: 0, flexGrow: 1, flexDirection: 'row', overflow: 'hidden' },
  pill: {
    height: COMPOSER_CONTROL_SIZE,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingLeft: 10,
    paddingRight: 6,
    borderRadius: radii.pill,
    backgroundColor: colors.translucentFill
  },
  label: {
    color: colors.textPrimary,
    fontSize: typography.metaSize,
    fontWeight: '500'
  }
}))
