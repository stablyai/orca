import type { CSSProperties } from 'react'
import { Check, SquareTerminal, Workflow, X } from 'lucide-react'
import { AgentQuestionIcon } from '@/components/agent/status/AgentQuestionIcon'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import { handleDotWaveAnimationStart } from '@/components/ui/shared-animation-clock'
import { cn } from '@/lib/class-names'
import { observeOffscreenAnimation } from '@/lib/window-activity/offscreen-animation-pause'
import type { WorkerDockGlyph as Glyph } from './worker-dock-card-order'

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
        <span
          key={index}
          style={style}
          className="block size-0.5 rounded-[1px] bg-agent-working-text"
        />
      ))}
    </span>
  )
}

export type WorkerDockChipMark = 'terminal' | 'workflow'

const ENDED_MARK_CLASS = 'flex size-2.5 items-center justify-center rounded-full text-chat-pane'

/** One 12px status mark. Each state has its own shape, not only its color; running turns on the
 *  app's one spinner clock, so a long list moves as one. The row's label carries the state for
 *  assistive technology. `chip` draws running as the chip's own mark. */
export function WorkerDockGlyph({
  glyph,
  chip = false,
  mark
}: {
  glyph: Glyph
  chip?: boolean
  /** The chip lists only commands or only workflows: running draws that instead of the grid. */
  mark?: WorkerDockChipMark
}) {
  return (
    <span
      aria-hidden="true"
      data-worker-dock-glyph={glyph}
      className="inline-flex size-3 shrink-0 items-center justify-center"
    >
      {glyph === 'ask' ? (
        <AgentQuestionIcon className="size-3" />
      ) : glyph === 'running' && chip && mark === 'terminal' ? (
        <SquareTerminal data-worker-dock-terminal="" className="size-3 text-agent-working-text" />
      ) : glyph === 'running' && chip && mark === 'workflow' ? (
        <Workflow data-worker-dock-workflow-mark="" className="size-3 text-agent-working-text" />
      ) : glyph === 'running' && chip ? (
        <WorkerDockDotGrid />
      ) : glyph === 'running' ? (
        <AgentWorkingSpinner size={10} />
      ) : glyph === 'failed' ? (
        <span className={cn(ENDED_MARK_CLASS, 'bg-destructive')}>
          <X className="size-2" strokeWidth={4} />
        </span>
      ) : glyph === 'done' ? (
        <span className={cn(ENDED_MARK_CLASS, 'bg-status-success')}>
          <Check className="size-2" strokeWidth={4} />
        </span>
      ) : (
        <span className="size-2 rounded-full border-[1.5px] border-muted-foreground" />
      )}
    </span>
  )
}
