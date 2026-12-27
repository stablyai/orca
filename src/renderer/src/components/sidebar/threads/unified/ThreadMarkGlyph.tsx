import { CircleAlert } from 'lucide-react'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { ThreadMark } from './thread-mark'
import { threadMarkWords } from './thread-mark-words'

export function ThreadMarkGlyph({ mark }: { mark: ThreadMark }): React.JSX.Element {
  const t = useTranslate()
  if (mark === 'unread') {
    return (
      <span className="flex size-3.5 items-center justify-center">
        <span className="size-2 rounded-full bg-unread" />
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
  // Only an unread finish has a mark.
  return <AgentStateDot state={mark} size="lg" title={null} unread={mark === 'done'} />
}
