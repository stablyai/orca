// Resolved ask folded to a single tappable row in Activity; tap expands the full comment card.
import { Pressable, Text, View } from 'react-native'
import { Check, ChevronRight, Minus } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useMobileMessageTime } from '../../session/native-chat/transcript/messages/use-mobile-message-time'
import { pressedStyle } from '../../theme/mobile-theme'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { BotItemFoldedAskSummary } from './bot-item-activity-fold'
import { styles as stylesSheet } from './mobile-bot-item-activity-styles'

export function MobileBotItemFoldedAskCard({
  summary,
  at,
  onExpand
}: {
  summary: BotItemFoldedAskSummary
  at: number
  onExpand: () => void
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const time = useMobileMessageTime()
  const statusLabel =
    summary.ended === 'replaced'
      ? t('bots.items.ask.replacedByNewer', 'Replaced by a newer question')
      : summary.ended === 'skipped'
        ? t('bots.items.ask.skipped', 'Skipped')
        : null
  const endedNote = summary.answeredCount < summary.total ? statusLabel : null
  const pair =
    summary.answer !== null
      ? `${summary.question} → ${summary.answer}${endedNote ? ` · ${endedNote}` : ''}`
      : statusLabel
        ? `${summary.question} · ${statusLabel}`
        : summary.question
  const spoken =
    summary.total > 1
      ? t('bots.items.activity.answeredSummary', '{{summary}} · {{count}} questions', {
          summary: pair,
          count: summary.total
        })
      : pair
  const answered = summary.answeredCount > 0
  return (
    <Pressable
      testID="bot-item-folded-ask"
      accessibilityRole="button"
      accessibilityLabel={
        answered
          ? t('bots.items.activity.expandAnsweredAsk', 'Show answered question: {{summary}}', {
              summary: spoken
            })
          : t('bots.items.activity.expandPreviousAsk', 'Show previous question: {{summary}}', {
              summary: spoken
            })
      }
      accessibilityState={{ expanded: false }}
      onPress={onExpand}
      style={({ pressed }) => [styles.foldedAsk, pressed && pressedStyle]}
    >
      <View style={styles.foldedAskIcon}>
        {answered ? (
          <Check size={14} color={colors.textMuted} strokeWidth={2.2} />
        ) : (
          <Minus size={14} color={colors.textMuted} strokeWidth={2.2} />
        )}
      </View>
      <Text style={styles.foldedAskText} numberOfLines={2} ellipsizeMode="tail">
        {summary.answer !== null ? (
          <>
            {`${summary.question} → `}
            <Text style={styles.foldedAskAnswer}>{summary.answer}</Text>
            {endedNote ? ` · ${endedNote}` : null}
            {summary.total > 1
              ? ` · ${t('bots.needs.questions', '{{count}} questions', { count: summary.total })}`
              : null}
          </>
        ) : (
          spoken
        )}
      </Text>
      <Text style={styles.meta} accessibilityLabel={time.full(at)}>
        {time.label(at)}
      </Text>
      <ChevronRight size={14} color={colors.textMuted} strokeWidth={2} />
    </Pressable>
  )
}
