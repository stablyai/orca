import { ActivityIndicator, Keyboard, Pressable } from 'react-native'
import { Eraser } from 'lucide-react-native'
import {
  COMPOSER_CONTROL_HIT_SLOP,
  composerInputStylesSheet as inputStylesSheet
} from '../../../../components/composer-input/composer-input-styles'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useKeyboardPersistingTaps } from '../../../../platform/keyboard/keyboard-persisting-taps'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import {
  mobileBotHomeClearDisabledHint,
  type MobileBotHomeClearState
} from './mobile-bot-home-clear'

/** Calm round clear button in a Bot Home Chat composer, sharing the exact /clear path. */
export function MobileBotHomeClearButton({
  state,
  disabledByComposer = false,
  onPress
}: {
  state: MobileBotHomeClearState
  disabledByComposer?: boolean
  onPress: () => void
}): React.JSX.Element | null {
  const inputStyles = useThemedStyles(inputStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const keepsFocus = useKeyboardPersistingTaps('always')
  if (!state.visible) {
    return null
  }
  const disabled = state.disabled || disabledByComposer
  const label = t('session.botHomeClear.action', 'Clear conversation')
  const hint = mobileBotHomeClearDisabledHint(state.disabledReason, t)
  return (
    <Pressable
      ref={keepsFocus}
      testID="bot-home-clear-button"
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ disabled, busy: state.busy }}
      aria-busy={state.busy || undefined}
      disabled={disabled}
      hitSlop={COMPOSER_CONTROL_HIT_SLOP}
      style={({ pressed }) => [
        inputStyles.controlButton,
        disabled && inputStyles.disabled,
        pressed && !disabled && inputStyles.pressed
      ]}
      onPress={() => {
        if (disabled) {
          return
        }
        Keyboard.dismiss()
        onPress()
      }}
    >
      {state.busy ? (
        <ActivityIndicator size="small" color={colors.textSecondary} />
      ) : (
        <Eraser size={18} color={colors.textPrimary} strokeWidth={2} />
      )}
    </Pressable>
  )
}
