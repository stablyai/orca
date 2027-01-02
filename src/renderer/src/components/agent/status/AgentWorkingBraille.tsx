import {
  BOX,
  GRID_COLUMNS,
  GRID_ROWS,
  FRAMES,
  LARGE_FRAMES,
  LARGE_STILL,
  STILL
} from '#shared/agent-status/presentation/agent-working-braille'
import React, { createContext, useContext } from 'react'
import { cn } from '@/lib/class-names'
import { observeOffscreenAnimation } from '@/lib/window-activity/offscreen-animation-pause'
import { handleBrailleSpinnerAnimationStart } from '@/components/ui/shared-animation-clock'

/** True inside the sidebar, whose dense rows need larger dots to stay legible. */
export const LargeWorkingDots = createContext(false)

// Shared elements, so a re-render skips the paths. The fill ignores a parent's svg text colour.
const dots = (frames: typeof FRAMES, still: string): React.JSX.Element => (
  <span
    style={{ width: `${100 * GRID_COLUMNS}%`, height: `${100 * GRID_ROWS}%` }}
    className="agent-working-braille-frames absolute top-0 left-0 block"
  >
    <svg
      viewBox={`0 0 ${GRID_COLUMNS * BOX} ${GRID_ROWS * BOX}`}
      className="block size-full fill-agent-working-text"
    >
      <path d={frames.lit} className="motion-reduce:hidden" />
      <path d={frames.half} opacity={0.5} className="motion-reduce:hidden" />
      {/* Reduced motion lights every dot so the still mark looks intentional (#9515). */}
      <path d={still} className="motion-safe:hidden" />
    </svg>
  </span>
)
const DOTS = dots(FRAMES, STILL)
const LARGE_DOTS = dots(LARGE_FRAMES, LARGE_STILL)

/** The "New agent loader": every braille frame sits in one grid stepped on the compositor
 *  (main.css), so each mark costs a single animation and no JS. */
export function AgentWorkingBraille({
  className,
  style
}: {
  className?: string
  style?: React.CSSProperties
}): React.JSX.Element {
  const large = useContext(LargeWorkingDots)
  return (
    <span
      ref={observeOffscreenAnimation}
      aria-hidden="true"
      onAnimationStart={handleBrailleSpinnerAnimationStart}
      data-agent-spinner=""
      style={style}
      className={cn('relative block shrink-0 overflow-hidden', className)}
    >
      {large ? LARGE_DOTS : DOTS}
    </span>
  )
}
