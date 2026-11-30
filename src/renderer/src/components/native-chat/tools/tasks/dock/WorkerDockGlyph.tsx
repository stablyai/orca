import { SquareTerminal } from 'lucide-react'
import { AgentQuestionIcon } from '@/components/agent/status/AgentQuestionIcon'
import { cn } from '@/lib/class-names'
import type { WorkerDockGlyph as Glyph } from './worker-dock-card-order'

import StatusIndicator from '@/components/sidebar/workspace-card/surface/StatusIndicator'

export function WorkerDockGlyph({
  glyph,
  terminal = false
}: {
  glyph: Glyph
  /** The chip lists only background commands: running draws a terminal instead of the worker grid. */
  terminal?: boolean
}) {
  return (
    <span
      aria-hidden="true"
      data-worker-dock-glyph={glyph}
      className="inline-flex size-3 shrink-0 items-center justify-center"
    >
      {glyph === 'ask' ? (
        <AgentQuestionIcon className="size-3" />
      ) : glyph === 'running' && terminal ? (
        <SquareTerminal data-worker-dock-terminal="" className="size-3 text-agent-working" />
      ) : glyph === 'running' || glyph === 'done' ? (
        <StatusIndicator status={glyph === 'running' ? 'working' : 'done'} showTooltip={false} />
      ) : (
        <span
          className={cn(
            'block size-2 rounded-full',
            glyph === 'failed' && 'bg-destructive',
            glyph === 'queued' && 'border-[1.5px] border-muted-foreground'
          )}
        />
      )}
    </span>
  )
}
