import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import type { ThreadMark } from './thread-mark'

export function ThreadMarkGlyph({ mark }: { mark: ThreadMark }): React.JSX.Element {
  return mark === 'unread' ? (
    <span className="size-1.5 rounded-full bg-unread" />
  ) : (
    // Only an unread finish has a mark.
    <AgentStateDot state={mark} title={null} unread={mark === 'done'} />
  )
}
