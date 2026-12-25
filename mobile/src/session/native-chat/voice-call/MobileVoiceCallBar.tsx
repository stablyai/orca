import { Pressable, Text, View } from 'react-native'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { pressedStyle, radii, spacing, typography } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import type { MobileVoiceCall } from './mobile-voice-call-context'

export function MobileVoiceCallBar({ call }: { call: MobileVoiceCall }): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const status = call.muted
    ? call.phase === 'thinking'
      ? t('chat.voiceCall.thinkingMuted', 'Thinking… Muted')
      : t('chat.voiceCall.muted', 'Muted')
    : call.phase === 'speaking'
      ? t('chat.voiceCall.speaking', 'Speaking…')
      : call.phase === 'thinking'
        ? t('chat.voiceCall.thinking', 'Thinking…')
        : call.unspoken
          ? t('chat.voiceCall.unspoken', "Couldn't speak the reply. Listening…")
          : t('chat.voiceCall.listening', 'Listening…')
  const action = (label: string, run: () => void): React.JSX.Element => (
    <Pressable
      style={({ pressed }) => [styles.action, pressed && pressedStyle]}
      accessibilityRole="button"
      onPress={run}
    >
      <Text style={styles.actionText}>{label}</Text>
    </Pressable>
  )
  return (
    <View style={styles.bar} testID="native-chat-voice-call">
      <Text style={styles.status} accessibilityLiveRegion="polite">
        {status}
      </Text>
      {call.phase === 'speaking'
        ? action(t('chat.voiceCall.stopSpeaking', 'Stop speaking'), call.skipSpeaking)
        : null}
      {action(
        call.muted ? t('chat.voiceCall.unmute', 'Unmute') : t('chat.voiceCall.mute', 'Mute'),
        call.toggleMute
      )}
      {action(t('chat.voiceCall.end', 'End call'), call.end)}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.xs
  },
  status: {
    flex: 1,
    color: colors.textSecondary,
    fontSize: typography.metaSize
  },
  action: {
    minHeight: 32,
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
    borderRadius: radii.control
  },
  actionText: {
    color: colors.textPrimary,
    fontSize: typography.metaSize,
    fontWeight: '600'
  }
}))
