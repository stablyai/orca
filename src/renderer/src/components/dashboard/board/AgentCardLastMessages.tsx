import { formatAgentTypeLabel } from '../../../../../shared/agent-status/presentation/agent-type-label'
import type { DashboardCard } from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

/** Clamped Kanban cards show the plain-text preview; the unclamped dialog keeps the full message. */
export function agentCardDisplayedMessage(
  card: Pick<DashboardCard, 'lastAgentMessage' | 'lastAgentMessagePreview'>,
  clamp: boolean
): string | undefined {
  if (!clamp) {
    return card.lastAgentMessage
  }
  return card.lastAgentMessagePreview !== undefined
    ? card.lastAgentMessagePreview || undefined
    : card.lastAgentMessage
}

export function hasAgentCardLastMessages(card: DashboardCard, clamp = true): boolean {
  return Boolean(card.lastUserMessage || agentCardDisplayedMessage(card, clamp))
}

/** Kanban cards clamp to a glance; the dialog shows the stored preview unclamped. */
export function AgentCardLastMessages({
  card,
  clamp,
  className
}: {
  card: DashboardCard
  clamp: boolean
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const agentMessage = agentCardDisplayedMessage(card, clamp)
  return (
    <div className={cn('flex w-full flex-col gap-0.5', className)}>
      {card.lastUserMessage ? (
        <div
          className={cn(
            'text-2xs leading-snug text-muted-foreground',
            clamp ? 'line-clamp-1' : 'whitespace-pre-wrap break-words'
          )}
        >
          <span className="font-medium text-foreground/45">
            {t('dashboardPopout.card.you', 'You')}
          </span>{' '}
          {card.lastUserMessage}
        </div>
      ) : null}
      {agentMessage ? (
        <div
          className={cn(
            'text-xs leading-snug text-foreground/90',
            clamp ? 'line-clamp-2' : 'whitespace-pre-wrap break-words'
          )}
        >
          <span className="font-medium text-foreground/45">
            {formatAgentTypeLabel(card.agentType)}
          </span>{' '}
          {agentMessage}
        </div>
      ) : null}
    </div>
  )
}
