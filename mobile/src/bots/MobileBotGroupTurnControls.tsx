import { Play, Square } from 'lucide-react-native'
import { Pressable, View } from 'react-native'
import { MobilePendingButton } from '../components/controls/MobilePendingButton'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import type { MobileBotGroupResume } from './use-mobile-bot-group-resume'
import { groupStylesSheet } from './mobile-bot-group-styles'

/** An unsettled room turn's Stop, with Resume before it while the member's queue is paused. */
export function MobileBotGroupTurnControls({
  botName,
  resume,
  onStop
}: {
  botName: string
  /** Sends everything the member's paused queue holds, in order. */
  resume?: MobileBotGroupResume
  onStop: () => void
}): React.JSX.Element {
  const styles = useThemedStyles(groupStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  return (
    <View style={styles.turnControls}>
      {resume ? (
        <MobilePendingButton
          label={t('chat.queuedMessages.resume', 'Resume')}
          accessibilityLabel={t(
            'chat.queuedMessages.resumeSending',
            'Resume sending the queued messages'
          )}
          icon={<Play size={12} color={colors.textPrimary} strokeWidth={2} />}
          style={styles.resume}
          labelStyle={styles.resumeLabel}
          spinnerColor={colors.textPrimary}
          hitSlop={10}
          pending={resume.pending}
          onPress={resume.press}
        />
      ) : null}
      {/* The chat's Stop glyph, in the time line's 24pt box. */}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('bots.groups.stopValue', 'Stop {{value0}}', { value0: botName })}
        hitSlop={10}
        onPress={onStop}
        style={({ pressed }) => [styles.metaButton, pressed && styles.metaPressed]}
      >
        <Square
          size={13}
          color={colors.textSecondary}
          fill={colors.textSecondary}
          strokeWidth={2.4}
        />
      </Pressable>
    </View>
  )
}
