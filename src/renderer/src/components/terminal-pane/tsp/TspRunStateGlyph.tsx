import {
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleHelp,
  CircleMinus,
  CirclePause,
  CircleStop,
  CircleX,
  Moon,
  type LucideIcon
} from 'lucide-react'
import { cn } from '@/lib/class-names'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'

/** The states tool calls, subagents and checklist items share a glyph vocabulary for. */
export type TspRunState =
  | 'pending'
  | 'running'
  | 'done'
  | 'failed'
  | 'cancelled'
  | 'ask'
  | 'idle'
  | 'parked'
  | 'dropped'
  | 'blocked'

const STATE_GLYPH: Readonly<Record<Exclude<TspRunState, 'running'>, LucideIcon>> = {
  pending: CircleDashed,
  done: CircleCheck,
  failed: CircleX,
  cancelled: CircleStop,
  ask: CircleHelp,
  idle: CirclePause,
  parked: Moon,
  dropped: CircleMinus,
  blocked: CircleAlert
}

export const TSP_RUN_STATE_TEXT_CLASS: Readonly<Record<TspRunState, string>> = {
  pending: 'text-chat-foreground-faint',
  running: 'text-agent-working-text',
  done: 'text-status-success',
  failed: 'text-destructive',
  cancelled: 'text-chat-foreground-faint',
  ask: 'text-status-warning-text',
  idle: 'text-chat-foreground-faint',
  parked: 'text-chat-foreground-faint',
  dropped: 'text-chat-foreground-faint',
  blocked: 'text-status-warning-text'
}

export const TSP_RUN_STATE_LABEL: Readonly<Record<TspRunState, string>> = {
  pending: 'Pending',
  running: 'Running',
  done: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
  ask: 'Needs approval',
  idle: 'Idle',
  parked: 'Parked',
  dropped: 'Dropped',
  blocked: 'Blocked'
}

/** A 14px state mark: the working ring while running (still under reduced motion), else a tinted glyph. */
export function TspRunStateGlyph({
  state,
  className
}: {
  state: TspRunState
  className?: string
}): React.JSX.Element {
  if (state === 'running') {
    return (
      <span
        role="img"
        aria-label={TSP_RUN_STATE_LABEL.running}
        className={cn('flex size-3.5 shrink-0 items-center justify-center', className)}
      >
        <AgentWorkingSpinner size={12} />
      </span>
    )
  }
  const Glyph = STATE_GLYPH[state]
  return (
    <span
      role="img"
      aria-label={TSP_RUN_STATE_LABEL[state]}
      className={cn(
        'flex size-3.5 shrink-0 items-center justify-center',
        TSP_RUN_STATE_TEXT_CLASS[state],
        className
      )}
    >
      <Glyph aria-hidden className="size-3.5" />
    </span>
  )
}
