import React from 'react'
import { ArrowUpRight, Bot, CircleCheck, CircleHelp, Loader2, Moon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { formatAgentTypeLabel } from '../../../../shared/agent-status/presentation/agent-type-label'
import type { OfficeSession } from '../../../../shared/offices/office-record'
import {
  openOfficeSession,
  useOfficeSessionView,
  type OfficeSessionStatus
} from './office-session-view'

export function OfficeSessionStatusMark({
  status
}: {
  status: OfficeSessionStatus
}): React.JSX.Element | null {
  const t = useTranslate()
  switch (status) {
    case 'starting':
    case 'working':
      return (
        <span className="inline-flex shrink-0 items-center gap-1 text-xs text-agent-working">
          <Loader2 className="size-3 animate-spin" aria-hidden />
          {status === 'starting'
            ? t('office.status.starting', 'Starting')
            : t('office.status.working', 'Working')}
        </span>
      )
    case 'needs-you':
      return (
        <span className="inline-flex shrink-0 items-center gap-1 text-xs text-agent-question-text">
          <CircleHelp className="size-3" aria-hidden />
          {t('office.status.needsYou', 'Needs you')}
        </span>
      )
    case 'done':
      return (
        <span className="inline-flex shrink-0 items-center gap-1 text-xs text-status-success">
          <CircleCheck className="size-3" aria-hidden />
          {t('office.status.done', 'Done')}
        </span>
      )
    case 'closed':
      return (
        <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
          <Moon className="size-3" aria-hidden />
          {t('office.status.closed', 'Closed')}
        </span>
      )
    case 'idle':
      return null
  }
}

export function openOfficeSessionOrSay(session: OfficeSession, failedText: string): void {
  void openOfficeSession(session).then(
    (opened) => (opened ? undefined : toast.error(failedText)),
    () => toast.error(failedText)
  )
}

/** One session a post started, as the office chat shows it: who, which session, how it's going, its latest words. */
export function OfficeSessionCard({ session }: { session: OfficeSession }): React.JSX.Element {
  const t = useTranslate()
  const view = useOfficeSessionView(session)
  const agentLabel = formatAgentTypeLabel(session.agent)
  const speaker =
    session.role === 'bot'
      ? t('office.chat.botSpeaker', 'Orca Bot · {{agent}}', { agent: agentLabel })
      : agentLabel
  const openLabel = t('office.chat.openSession', 'Open session')
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border bg-foreground/[0.015] px-3 py-2.5">
      <div className="flex min-w-0 items-center gap-2 text-sm">
        {session.role === 'bot' ? (
          <Bot className="size-3.5 shrink-0 text-ai-action-accent" aria-hidden />
        ) : (
          <AgentTypeIcon agentType={session.agent} size={14} />
        )}
        <span className="shrink-0 font-semibold text-chat-foreground-strong">{speaker}</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {view.title || t('office.chat.untitledSession', 'New session')}
        </span>
        <OfficeSessionStatusMark status={view.status} />
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={openLabel}
          title={openLabel}
          onClick={() =>
            openOfficeSessionOrSay(
              session,
              t('office.chat.openFailed', 'Could not open this session.')
            )
          }
        >
          <ArrowUpRight className="size-3.5" />
        </Button>
      </div>
      {view.reply ? (
        <p
          className={cn(
            'line-clamp-6 text-sm leading-relaxed whitespace-pre-wrap text-chat-foreground',
            view.status === 'working' && 'text-chat-foreground-faint'
          )}
        >
          {view.reply}
        </p>
      ) : null}
    </div>
  )
}
