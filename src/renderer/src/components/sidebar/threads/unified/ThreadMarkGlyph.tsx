import { CircleAlert } from 'lucide-react'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { agentStateLabel } from '@/lib/agent-status/presentation/agent-state-label'
import { cn } from '@/lib/class-names'
import type { ThreadMark } from './thread-mark'
import { threadMarkWords } from './thread-mark-words'

export function ThreadMarkGlyph({ mark }: { mark: ThreadMark }): React.JSX.Element {
  const t = useTranslate()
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
  return <AgentStateDot state={mark} size="lg" title={null} />
}
