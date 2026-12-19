import { Keyboard, Pressable, Text } from 'react-native'
import { Gauge } from 'lucide-react-native'
import { pressedStyle, radii, spacing, typography } from '../../../../theme/mobile-theme'
import {
  COMPOSER_CONTROL_HIT_SLOP,
  COMPOSER_CONTROL_SIZE
} from '../../../../components/composer-input/composer-input-styles'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type { SessionOptionDescriptor } from '../../../../../../src/shared/native-chat/input/native-chat-session-options'
import { mobileNativeChatSessionOptionSay } from './native-chat-session-option-copy'
import { mobileSessionOptionSummaryValue } from './mobile-native-chat-session-option-labels'
import { composerEffortChipText, composerEffortReported } from './mobile-composer-effort-chip'

/** The running effort beside the model pill; a tap opens the effort levels on their own. */
export function MobileNativeChatEffortChip({
  descriptor,
  disabled,
  onPress
}: {
  descriptor: SessionOptionDescriptor
  disabled: boolean
  onPress: () => void
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const say = mobileNativeChatSessionOptionSay(t)
  return (
    <Pressable
      accessibilityLabel={
        composerEffortReported(descriptor)
          ? t('chat.sessionOptionPickers.effortChipLabel', 'Effort, {{value}}', {
              value: mobileSessionOptionSummaryValue(descriptor, t)
            })
          : say('effort')
      }
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={COMPOSER_CONTROL_HIT_SLOP}
      style={({ pressed }) => [styles.chip, pressed && !disabled && styles.pressed]}
      onPress={() => {
        if (!disabled) {
          onPress()
          Keyboard.dismiss()
        }
      }}
      testID="native-chat-effort-chip"
    >
      <Gauge
        size={15}
        color={disabled ? colors.textMuted : colors.textSecondary}
        strokeWidth={2.2}
      />
      <Text style={[styles.text, disabled && styles.textDisabled]} numberOfLines={1}>
        {composerEffortChipText(descriptor, say)}
      </Text>
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    height: COMPOSER_CONTROL_SIZE,
    paddingHorizontal: 12,
    borderRadius: radii.pill,
    backgroundColor: colors.composerControl,
    flexShrink: 0
  },
  text: {
    color: colors.textPrimary,
    fontSize: typography.bodySize,
    fontWeight: '500'
  },
  textDisabled: {
    color: colors.textMuted
  },
  pressed: pressedStyle
}))
