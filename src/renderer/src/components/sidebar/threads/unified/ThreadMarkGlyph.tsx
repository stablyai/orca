import { Activity, AlarmClock, CircleAlert } from 'lucide-react'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { agentStateLabel } from '@/lib/agent-status/presentation/agent-state-label'
import { cn } from '@/lib/class-names'
import type { ThreadMark } from './thread-mark'
import { threadMarkWords } from './thread-mark-words'

export function ThreadMarkGlyph({
  mark,
  quiet = false
}: {
  mark: ThreadMark
  /** In the list, background tasks are not news. */
  quiet?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  if (mark === 'asked') {
    return (
      <span
        aria-label={t('sidebar.cardSlot.asked', 'Asked for you')}
        className="flex size-3.5 items-center justify-center"
      >
        <span className="size-2 rounded-full bg-unread" />
      </span>
    )
  }
  // Only an unread finish has a mark.
  if (mark === 'unread' || mark === 'done') {
    return (
      <span
        aria-label={t('sidebar.cardSlot.unread', 'Unread result')}
        className="flex size-3.5 items-center justify-center"
      >
        <span className="size-2 rounded-full bg-agent-done" />
      </span>
    )
  }
  if (mark === 'woke') {
    return (
      <AlarmClock
        role="img"
        aria-label={t('threads.snooze.wokeFrom', 'Woke from snooze')}
        className="size-3 text-foreground"
      />
    )
  }
  if (mark === 'working') {
    return (
      <span
        aria-label={agentStateLabel('working', t)}
        className="flex size-3.5 items-center justify-center"
      >
        <AgentWorkingSpinner size={11} />
      </span>
    )
  }
  if (mark === 'failed' || mark === 'limited') {
    return (
      <span aria-label={threadMarkWords(mark, t)?.[0]}>
        <CircleAlert
          className={cn('size-3.5', mark === 'failed' ? 'text-destructive' : 'text-agent-question')}
        />
      </span>
    )
  }
  if (quiet && mark === 'monitoring') {
    return (
      <span aria-label={agentStateLabel('monitoring', t)}>
        <Activity className="size-3.5 text-muted-foreground" />
      </span>
    )
  }
  return <AgentStateDot state={mark} size="lg" title={null} />
}
