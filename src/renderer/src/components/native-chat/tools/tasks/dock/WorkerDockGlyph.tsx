import type { CSSProperties } from 'react'
import { Activity, Bot, CircleHelp, SquareTerminal, Workflow, type LucideIcon } from 'lucide-react'
import { AgentQuestionIcon } from '@/components/agent/status/AgentQuestionIcon'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import { handleDotWaveAnimationStart } from '@/components/ui/shared-animation-clock'
import { cn } from '@/lib/class-names'
import { observeOffscreenAnimation } from '@/lib/window-activity/offscreen-animation-pause'
import type { WorkerDockGlyph as Glyph } from './worker-dock-card-order'

import type { WorkerDockEntry } from '../../../../../../../shared/orchestration/dock/worker-dock'
const DOCK_KIND_ICONS = {
  worker: Bot,
  agent: Bot,
  command: SquareTerminal,
  monitor: Activity,
  workflow: Workflow,
  unknown: CircleHelp
} as const satisfies Record<WorkerDockEntry['kind'], LucideIcon>

export function WorkerDockKindIcon({ kind }: { kind: WorkerDockEntry['kind'] }) {
  const Icon = DOCK_KIND_ICONS[kind]
  return (
    <Icon
      aria-hidden="true"
      data-worker-dock-kind={kind}
      className="size-3.5 shrink-0 text-muted-foreground"
    />
  )
}

// Offset each diagonal by three 12 Hz spinner steps so the cells never need intervening frames.
const DOT_GRID_CELLS: readonly CSSProperties[] = Array.from({ length: 9 }, (_, index) => ({
  animationDelay: `${250 * (Math.floor(index / 3) + (index % 3))}ms`
}))

/** The chip's running mark: a small dot grid whose opacity wave runs on the compositor (main.css),
 *  stops offscreen and holds still under reduced motion. */
function WorkerDockDotGrid() {
  return (
    <span
      ref={observeOffscreenAnimation}
      onAnimationStart={handleDotWaveAnimationStart}
      data-worker-dock-dot-grid=""
      className="worker-dock-dot-grid grid grid-cols-[repeat(3,2px)] gap-px"
    >
      {DOT_GRID_CELLS.map((style, index) => (
        <span key={index} style={style} className="block size-0.5 rounded-[1px] bg-agent-working" />
      ))}
    </span>
  )
}

/** One 12px status mark: amber question, red dot, yellow spinner, grey ring or green dot. The row's
 *  label carries the state for assistive technology, so the mark itself is decorative. `chip`
 *  draws running as a quiet dot grid instead of the spinner, for the always-visible chip. */
export function WorkerDockGlyph({
  glyph,
  chip = false,
  terminal = false
}: {
  glyph: Glyph
  chip?: boolean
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
      ) : glyph === 'running' && chip && terminal ? (
        <SquareTerminal data-worker-dock-terminal="" className="size-3 text-agent-working" />
      ) : glyph === 'running' && chip ? (
        <WorkerDockDotGrid />
      ) : glyph === 'running' ? (
        <AgentWorkingSpinner size={10} />
      ) : (
        <span
          className={cn(
            'block size-2 rounded-full',
            glyph === 'failed' && 'bg-destructive',
            glyph === 'done' && 'bg-status-success',
            glyph === 'queued' && 'border-[1.5px] border-muted-foreground'
          )}
        />
      )}
    </span>
  )
}
