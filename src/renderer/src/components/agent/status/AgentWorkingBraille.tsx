import React from 'react'
import { cn } from '@/lib/class-names'
import { observeOffscreenAnimation } from '@/lib/window-activity/offscreen-animation-pause'
import { handleBrailleSpinnerAnimationStart } from '@/components/ui/shared-animation-clock'

const BRAILLE_FRAMES = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'
const BOX = 12
const DOT = 2
const CORNER = 0.4
const COLUMNS = [3, 7]
const ROW_PITCH = 10 / 3
const TOP = (BOX - (2 * ROW_PITCH + DOT)) / 2
// Folded: one long row wastes most of its GPU raster tiles. Cells sit a box apart, so a step moves whole pixels at 1x.
const GRID_COLUMNS = 5
const GRID_ROWS = 4

// Every mark parses these paths, so keep the numbers short.
const round = (value: number): number => Math.round(value * 100) / 100

// Bit n of a braille character is dot n+1: 1-3 run down the left column, 4-6 down the right.
function dotPath(dot: number, cell: number): string {
  const x = (cell % GRID_COLUMNS) * BOX + COLUMNS[Math.floor(dot / 3)]! + CORNER
  const y = Math.floor(cell / GRID_COLUMNS) * BOX + TOP + (dot % 3) * ROW_PITCH
  const side = round(DOT - 2 * CORNER)
  const corner = (dx: number, dy: number): string => `a${CORNER} ${CORNER} 0 0 1 ${dx} ${dy}`
  return `M${round(x)} ${round(y)}h${side}${corner(CORNER, CORNER)}v${side}${corner(-CORNER, CORNER)}h${-side}${corner(-CORNER, -CORNER)}v${-side}${corner(CORNER, -CORNER)}z`
}

function dotsPath(mask: number, cell = 0): string {
  return [0, 1, 2, 3, 4, 5].map((dot) => (mask & (1 << dot) ? dotPath(dot, cell) : '')).join('')
}

const MASKS = Array.from(BRAILLE_FRAMES, (frame) => frame.charCodeAt(0) & 0b111111)

// Each frame, then its in-between, where only the changing dots are half lit.
const FRAMES = MASKS.reduce(
  (paths, mask, index) => {
    const next = MASKS[(index + 1) % MASKS.length]!
    return {
      lit: paths.lit + dotsPath(mask, 2 * index) + dotsPath(mask & next, 2 * index + 1),
      half: paths.half + dotsPath(mask ^ next, 2 * index + 1)
    }
  },
  { lit: '', half: '' }
)

// Shared elements, so a re-render skips the paths. The fill ignores a parent's svg text colour.
const DOTS = (
  <span
    style={{ width: `${100 * GRID_COLUMNS}%`, height: `${100 * GRID_ROWS}%` }}
    className="agent-working-braille-frames absolute top-0 left-0 block"
  >
    <svg
      viewBox={`0 0 ${GRID_COLUMNS * BOX} ${GRID_ROWS * BOX}`}
      className="block size-full fill-agent-working-text"
    >
      <path d={FRAMES.lit} className="motion-reduce:hidden" />
      <path d={FRAMES.half} opacity={0.5} className="motion-reduce:hidden" />
      {/* Reduced motion lights every dot so the still mark looks intentional (#9515). */}
      <path d={dotsPath(0b111111)} className="motion-safe:hidden" />
    </svg>
  </span>
)

/** The "New agent loader": every braille frame sits in one grid stepped on the compositor
 *  (main.css), so each mark costs a single animation and no JS. */
export function AgentWorkingBraille({
  className,
  style
}: {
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
      {DOTS}
    </span>
  )
}
