import type { NativeChatTurnBoundary as NativeChatTurnBoundaryData } from '#shared/native-chat/transcript/turns/native-chat-turn-boundaries'
import { useTranslate, useIntlLocale } from '@/i18n/use-translate'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'

const BOUNDARY_TIME_FORMAT: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' }

function TurnBoundaryLine({
  label,
  name,
  sessionId,
  startedAt,
  kind,
  sourceKnown,
  reply = false
}: {
  label: string
  name?: string | null
  sessionId?: string | null
  startedAt?: number | null
  kind: string
  sourceKnown?: boolean
  reply?: boolean
}) {
  const locale = useIntlLocale()
  const time =
    startedAt != null ? uiDateTimeFormat(BOUNDARY_TIME_FORMAT, locale).format(startedAt) : null
  const session = sessionId ? sessionId.slice(0, 8) : null
  const accessibleLabel = [label, name, session, time].filter(Boolean).join(' · ')
  return (
    <div
      role="separator"
      aria-label={accessibleLabel}
      data-native-chat-turn-boundary={reply ? undefined : kind}
      data-native-chat-reply-boundary={reply ? 'true' : undefined}
      data-source-known={sourceKnown === undefined ? undefined : String(sourceKnown)}
      className={`flex w-full min-w-0 select-none items-center gap-2 ${reply ? 'h-5' : 'h-7'}`}
    >
      <span className="h-px w-4 shrink-0 bg-border" />
      <span className="flex min-w-0 items-center gap-1.5 overflow-hidden text-2xs text-chat-foreground-faint whitespace-nowrap">
        <span className="truncate font-medium">{label}</span>
        {name && (
          <span className="max-w-48 truncate" title={name}>
            {name}
          </span>
        )}
        {session && (
          <span className="truncate" title={sessionId ?? undefined}>
            {session}
          </span>
        )}
        {time && (
          <time
            className="truncate"
            dateTime={startedAt != null ? new Date(startedAt).toISOString() : undefined}
          >
            {time}
          </time>
        )}
      </span>
      <span className="h-px min-w-4 flex-1 bg-border" />
    </div>
  )
}

export function NativeChatTurnBoundary({ boundary }: { boundary: NativeChatTurnBoundaryData }) {
  const t = useTranslate()
  const labels: Record<NativeChatTurnBoundaryData['kind'], string> = {
    user: t('components.native-chat.turnBoundary.user', 'User turn'),
    automation: t('components.native-chat.turnBoundary.automation', 'Automation'),
    'agent-mail': t('components.native-chat.turnBoundary.agent-mail', 'Agent mail'),
    task: t('components.native-chat.turnBoundary.task', 'Cross-bot task'),
    'cross-bot': t('components.native-chat.turnBoundary.cross-bot', 'Cross-bot turn'),
    system: t('components.native-chat.turnBoundary.system', 'System turn'),
    agent: t('components.native-chat.turnBoundary.agent', 'Agent turn')
  }
  const label =
    boundary.kind === 'automation'
      ? boundary.trigger === 'scheduled'
        ? t('components.native-chat.turnBoundary.automationScheduled', 'Scheduled automation')
        : boundary.trigger === 'event'
          ? t('components.native-chat.turnBoundary.automationEvent', 'Event automation')
          : labels.automation
      : labels[boundary.kind]
  return (
    <TurnBoundaryLine
      label={label}
      name={boundary.sourceKnown ? boundary.name : null}
      sessionId={boundary.sourceKnown ? boundary.sessionId : null}
      startedAt={boundary.startedAt}
      kind={boundary.kind}
      sourceKnown={boundary.sourceKnown}
    />
  )
}

export function NativeChatReplyBoundary() {
  const t = useTranslate()
  return (
    <TurnBoundaryLine
      label={t('components.native-chat.turnBoundary.reply', 'System wake')}
      kind="reply"
      reply
    />
  )
}
