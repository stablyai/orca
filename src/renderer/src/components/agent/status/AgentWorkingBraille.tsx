import {
  BOX,
  brailleSheet,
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

// Share the SVG between marks. Build the larger sheet only if someone turns it on.
function dots(columns: number, paths: string[], still: string): React.JSX.Element {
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
        <path d={still} className="motion-safe:hidden" />
      </svg>
    </span>
  )
}

function dotsForSize(large: boolean) {
  const frames = large ? LARGE_FRAMES : FRAMES
  const still = large ? LARGE_STILL : STILL
  const standard = dots(GRID_COLUMNS, [frames.lit, frames.half], still)
  let smoothDots: React.JSX.Element | undefined
  return (smooth: boolean): React.JSX.Element => {
    if (!smooth) {
      return standard
    }
    if (!smoothDots) {
      const { columns, paths } = brailleSheet(10, large)
      smoothDots = dots(columns, paths, still)
    }
    return smoothDots
  }
}

const regularDots = dotsForSize(false)
const largeDots = dotsForSize(true)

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
      {large ? largeDots(smooth) : regularDots(smooth)}
    </span>
  )
}
