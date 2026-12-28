import { Goal } from 'lucide-react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  formatPiGoalElapsed,
  formatPiGoalTokens,
  piGoalEventObjectiveSummary,
  piGoalEventSummaryText,
  type PiGoalEventDetails,
  type PiGoalEventKind,
  type PiGoalEventUsage
} from '../../../../../../shared/native-chat/transcript/notices/pi-goal-event'
import { NativeChatEventRow } from '../events/NativeChatEventRow'

function translateGoalStatus(kind: PiGoalEventKind, t: Translate): string {
  switch (kind) {
    case 'active':
      return t('components.native-chat.piGoal.status.active', 'active')
    case 'continuation':
      return t('components.native-chat.piGoal.status.continuation', 'continuing')
    case 'paused':
      return t('components.native-chat.piGoal.status.paused', 'paused')
    case 'resumed':
      return t('components.native-chat.piGoal.status.resumed', 'resumed')
    case 'cleared':
      return t('components.native-chat.piGoal.status.cleared', 'cleared')
    case 'budget_limited':
      return t('components.native-chat.piGoal.status.budgetLimited', 'budget reached')
    case 'complete':
      return t('components.native-chat.piGoal.status.complete', 'achieved')
  }
}

function translateGoalUsage(usage: PiGoalEventUsage, t: Translate): string {
  if ('tokenBudget' in usage) {
    return t('components.native-chat.piGoal.tokenUsage', '{{used}} / {{budget}} tokens', {
      used: formatPiGoalTokens(usage.tokensUsed),
      budget: formatPiGoalTokens(usage.tokenBudget)
    })
  }
  return formatPiGoalElapsed(usage.timeUsedSeconds)
}

export function NativeChatPiGoalEventRow({
  event,
  fallbackText,
  messageId,
  timestamp = null
}: {
  event: PiGoalEventDetails | null
  fallbackText: string
  messageId?: string
  timestamp?: number | null
}): React.JSX.Element {
  const t = useTranslate()
  if (!event) {
    return (
      <NativeChatEventRow
        icon={<Goal aria-hidden className="size-3.5" />}
        label={fallbackText}
        timestamp={timestamp}
      >
        {fallbackText}
      </NativeChatEventRow>
    )
  }
  const goalLabel = t('components.native-chat.piGoal.label', 'Goal')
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
  return (
    <NativeChatEventRow
      icon={<Goal aria-hidden className="size-3.5" />}
      badge={event.kind === 'complete' ? 'passed' : undefined}
      label={label}
      timestamp={timestamp}
      disclosureKey={messageId ? `pi-goal:${messageId}` : undefined}
      details={
        hasDetails ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
            <dt className="text-chat-foreground-faint">
              {t('components.native-chat.piGoal.statusLabel', 'Status')}
            </dt>
            <dd className="text-chat-foreground">{statusLabel}</dd>
            {event.objective ? (
              <>
                <dt className="text-chat-foreground-faint">
                  {t('components.native-chat.piGoal.objectiveLabel', 'Goal')}
                </dt>
                <dd className="whitespace-pre-wrap break-words text-chat-foreground">
                  {event.objective}
                </dd>
              </>
            ) : null}
            {usageLabel ? (
              <>
                <dt className="text-chat-foreground-faint">
                  {t('components.native-chat.piGoal.usageLabel', 'Usage')}
                </dt>
                <dd className="tabular-nums text-chat-foreground">{usageLabel}</dd>
              </>
            ) : null}
          </dl>
        ) : undefined
      }
    >
      <span className="shrink-0 font-medium text-chat-foreground">{goalLabel}</span>
      <span className="min-w-0 truncate">
        {objectiveSummary ? `· ${statusLabel} · ${objectiveSummary}` : `· ${statusLabel}`}
      </span>
      {usageLabel ? <span className="shrink-0 tabular-nums">{`· ${usageLabel}`}</span> : null}
    </NativeChatEventRow>
  )
}
