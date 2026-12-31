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
      testID={testID}
    >
      <Icon size={15} color={colors.textPrimary} strokeWidth={2} />
      <View style={styles.labelRoom}>
        <View style={styles.labelLine} />
        <Text style={styles.label}>{label}</Text>
      </View>
      <X size={14} color={colors.textMuted} strokeWidth={2} />
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  chip: {
    height: COMPOSER_CONTROL_SIZE,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingLeft: 10,
    paddingRight: 6,
    borderRadius: radii.pill,
    backgroundColor: colors.translucentFill,
    // From the icon and the X alone up to the whole label, in the room the model pill leaves.
    flexGrow: 1,
    flexBasis: 53,
    maxWidth: 'max-content'
  },
  // A label that does not fit wraps below this line, out of sight.
  labelRoom: {
    flex: 1,
    height: COMPOSER_CONTROL_SIZE,
    overflow: 'hidden',
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center'
  },
  labelLine: { height: COMPOSER_CONTROL_SIZE },
  label: {
    color: colors.textPrimary,
    fontSize: typography.metaSize,
    fontWeight: '500'
  }
}))
