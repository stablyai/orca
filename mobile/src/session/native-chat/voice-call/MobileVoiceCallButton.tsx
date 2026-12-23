import { useContext } from 'react'
import { Pressable } from 'react-native'
import { Phone, PhoneOff } from 'lucide-react-native'
import {
  COMPOSER_CONTROL_HIT_SLOP,
  composerInputStylesSheet
} from '../../../components/composer-input/composer-input-styles'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { MobileVoiceCallContext } from './mobile-voice-call-context'

/** Starts or ends a voice call, beside the composer's mic. */
export function MobileVoiceCallButton(): React.JSX.Element | null {
  const call = useContext(MobileVoiceCallContext)
  const styles = useThemedStyles(composerInputStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  if (!call) {
    return null
  }
  const active = call.phase !== 'off'
  const Icon = active ? PhoneOff : Phone
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        active ? t('chat.voiceCall.end', 'End call') : t('chat.voiceCall.start', 'Start voice call')
      }
      accessibilityState={{ selected: active }}
      style={({ pressed }) => [styles.ghostButton, pressed && styles.pressed]}
      hitSlop={COMPOSER_CONTROL_HIT_SLOP}
      onPress={active ? call.end : call.start}
    >
      <Icon size={18} strokeWidth={2} color={colors.textPrimary} />
    </Pressable>
  )
}
