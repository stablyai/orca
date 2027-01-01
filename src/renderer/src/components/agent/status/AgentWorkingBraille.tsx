import {
  BOX,
  brailleSheet,
  GRID_COLUMNS,
  GRID_ROWS,
  FRAMES,
  STILL
} from '#shared/agent-status/presentation/agent-working-braille'
import React from 'react'
import { cn } from '@/lib/class-names'
import { observeOffscreenAnimation } from '@/lib/window-activity/offscreen-animation-pause'
import { handleBrailleSpinnerAnimationStart } from '@/components/ui/shared-animation-clock'

// Share the SVG between marks. Build the larger sheet only if someone turns it on.
function dots(columns: number, paths: string[]) {
  return (
    <span
      style={{ width: `${100 * columns}%`, height: `${100 * GRID_ROWS}%` }}
      className="agent-working-braille-frames absolute top-0 left-0 block"
      data-smooth={columns !== GRID_COLUMNS || undefined}
    >
      <svg
        viewBox={`0 0 ${columns * BOX} ${GRID_ROWS * BOX}`}
        className="block size-full fill-agent-working-text"
      >
        {paths.map((d, i) => (
          <path
            key={i}
            d={d}
            opacity={(paths.length - i) / paths.length}
            className="motion-reduce:hidden"
          />
        ))}
        {/* Reduced motion lights every dot so the still mark looks intentional (#9515). */}
        <path d={STILL} className="motion-safe:hidden" />
      </svg>
    </span>
  )
}

const DOTS = dots(GRID_COLUMNS, [FRAMES.lit, FRAMES.half])
let smoothDots: React.JSX.Element | undefined
function getSmoothDots(): React.JSX.Element {
  if (!smoothDots) {
    const { columns, paths } = brailleSheet(10)
    smoothDots = dots(columns, paths)
  }
  return smoothDots
}

/** The "New agent loader": every braille frame sits in one grid stepped on the compositor
 *  (main.css), so each mark costs a single animation and no JS. */
export function AgentWorkingBraille({
  smooth,
  className,
  style
}: {
  smooth: boolean
  className?: string
  style?: React.CSSProperties
}): React.JSX.Element {
  return (
    <span
      ref={observeOffscreenAnimation}
      aria-hidden="true"
      onAnimationStart={handleBrailleSpinnerAnimationStart}
      data-agent-spinner=""
      style={style}
      className={cn('relative block shrink-0 overflow-hidden', className)}
    >
      {smooth ? getSmoothDots() : DOTS}
    </span>
  )
}
