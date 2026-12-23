import { Text, View } from 'react-native'
import { Goal } from 'lucide-react-native'
import {
  formatPiGoalElapsed,
  formatPiGoalTokens,
  piGoalEventObjectiveSummary,
  piGoalEventSummaryText,
  type PiGoalEventDetails,
  type PiGoalEventKind,
  type PiGoalEventUsage
} from '../../../../../../src/shared/native-chat/transcript/notices/pi-goal-event'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { INLINE_TEXT_SELECTION } from '../../../../platform/text-selection/inline-text-selection'
import { spacing, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { scaledType } from '../messages/mobile-native-chat-message-styles'
import {
  EVENT_GLYPH_SIZE,
  MobileNativeChatEventName,
  MobileNativeChatEventRow
} from '../messages/MobileNativeChatEventRow'

function translateGoalStatus(kind: PiGoalEventKind, t: Translate): string {
  switch (kind) {
    case 'active':
      return t('chat.piGoal.status.active', 'active')
    case 'continuation':
      return t('chat.piGoal.status.continuation', 'continuing')
    case 'paused':
      return t('chat.piGoal.status.paused', 'paused')
    case 'resumed':
      return t('chat.piGoal.status.resumed', 'resumed')
    case 'cleared':
      return t('chat.piGoal.status.cleared', 'cleared')
    case 'budget_limited':
      return t('chat.piGoal.status.budgetLimited', 'budget reached')
    case 'complete':
      return t('chat.piGoal.status.complete', 'achieved')
  }
}

function translateGoalUsage(usage: PiGoalEventUsage, t: Translate): string {
  if ('tokenBudget' in usage) {
    return t('chat.piGoal.tokenUsage', '{{used}} / {{budget}} tokens', {
      used: formatPiGoalTokens(usage.tokensUsed),
      budget: formatPiGoalTokens(usage.tokenBudget)
    })
  }
  return formatPiGoalElapsed(usage.timeUsedSeconds)
}

export function MobileNativeChatPiGoalEventRow({
  event,
  fallbackText,
  fontScale,
  timestamp,
  onLongPress
}: {
  event: PiGoalEventDetails | null
  fallbackText: string
  fontScale: number
  timestamp?: number | null
  onLongPress?: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const icon = <Goal size={EVENT_GLYPH_SIZE} color={colors.textMuted} aria-hidden />

  if (!event) {
    return (
      <MobileNativeChatEventRow
        icon={icon}
        label={fallbackText}
        timestamp={timestamp}
        fontScale={fontScale}
        onLongPress={onLongPress}
      >
        {fallbackText}
      </MobileNativeChatEventRow>
    )
  }

  const goalLabel = t('chat.piGoal.label', 'Goal')
  const statusLabel = translateGoalStatus(event.kind, t)
  const usageLabel = event.usage ? translateGoalUsage(event.usage, t) : undefined
  const objectiveSummary = event.objective
    ? piGoalEventObjectiveSummary(event.objective)
    : undefined
  const label = piGoalEventSummaryText(event, {
    prefix: goalLabel,
    status: statusLabel,
    objectiveSummary,
    usage: usageLabel
  })
  const hasDetails = Boolean(event.objective || usageLabel)
  const labelStyle = [styles.label, scaledType(typography.metaSize, fontScale)]
  const valueStyle = [styles.value, scaledType(typography.bodySize, fontScale)]

  return (
    <MobileNativeChatEventRow
      icon={icon}
      badge={event.kind === 'complete' ? 'passed' : undefined}
      label={label}
      preview={objectiveSummary}
      value={usageLabel}
      timestamp={timestamp}
      sheetTitle={`${goalLabel} · ${statusLabel}`}
      sheetSubtitle={usageLabel}
      fontScale={fontScale}
      onLongPress={onLongPress}
      details={
        hasDetails ? (
          <View style={styles.details}>
            <Text selectable={INLINE_TEXT_SELECTION} style={valueStyle}>
              <Text style={labelStyle}>{t('chat.piGoal.statusLabel', 'Status')}: </Text>
              {statusLabel}
            </Text>
            {event.objective ? (
              <Text selectable={INLINE_TEXT_SELECTION} style={valueStyle}>
                <Text style={labelStyle}>{t('chat.piGoal.objectiveLabel', 'Goal')}: </Text>
                {event.objective}
              </Text>
            ) : null}
            {usageLabel ? (
              <Text selectable={INLINE_TEXT_SELECTION} style={valueStyle}>
                <Text style={labelStyle}>{t('chat.piGoal.usageLabel', 'Usage')}: </Text>
                {usageLabel}
              </Text>
            ) : null}
          </View>
        ) : undefined
      }
    >
      <MobileNativeChatEventName>{goalLabel}</MobileNativeChatEventName>
      {` · ${statusLabel}`}
    </MobileNativeChatEventRow>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  details: {
    gap: spacing.sm
  },
  label: {
    color: colors.textMuted
  },
  value: {
    color: colors.textPrimary
  }
}))
