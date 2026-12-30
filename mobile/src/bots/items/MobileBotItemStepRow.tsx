// Up and down through the list the item opened from, on their own row under the comment box, where a
// thumb reaches them: [up] "4 of 6" [down].
import { Pressable, Text, View } from 'react-native'
import { ChevronDown, ChevronUp, type LucideIcon } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { feedback, radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { PhoneBotItemStepper } from './use-phone-bot-item-walk'

const STEP_BUTTON = 40
export const ITEM_STEP_ROW_HEIGHT = STEP_BUTTON + spacing.xs

export function MobileBotItemStepRow({
  stepper,
  online
}: {
  stepper: PhoneBotItemStepper
  /** Offline, both arrows rest, as on the desktop. */
  online: boolean
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.row}>
      <StepButton
        icon={ChevronUp}
        label={t('bots.items.view.previous', 'Previous item')}
        disabled={!online || !stepper.canStep(-1)}
        onPress={() => stepper.step(-1)}
      />
      <Text style={styles.place} numberOfLines={1}>
        {t('bots.items.view.placeOf', '{{index}} of {{total}}', {
          index: stepper.index,
          total: stepper.total
        })}
      </Text>
      <StepButton
        icon={ChevronDown}
        label={t('bots.items.view.next', 'Next item')}
        disabled={!online || !stepper.canStep(1)}
        onPress={() => stepper.step(1)}
      />
    </View>
  )
}

function StepButton({
  icon: Icon,
  label,
  disabled,
  onPress
}: {
  icon: LucideIcon
  label: string
  disabled: boolean
  onPress: () => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      style={({ pressed }) => [
        styles.button,
        pressed && styles.pressed,
        disabled && styles.disabled
      ]}
    >
      <Icon size={20} color={colors.textSecondary} />
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    minHeight: STEP_BUTTON,
    marginTop: spacing.xs,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center'
  },
  place: { ...type.footnote, color: colors.textSecondary, flexShrink: 1 },
  button: {
    width: 56,
    minHeight: STEP_BUTTON,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.control
  },
  pressed: { backgroundColor: colors.translucentFill },
  disabled: { opacity: feedback.disabledOpacity }
}))
