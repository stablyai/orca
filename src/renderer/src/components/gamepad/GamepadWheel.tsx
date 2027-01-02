import { useId } from 'react'
import { SquareTerminal } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { TerminalQuickCommand } from '#shared/terminal/quick-commands/terminal-quick-command-types'
import { getTerminalQuickCommandBody } from '#shared/terminal/quick-commands/terminal-quick-commands'
import { GamepadGlyph } from './GamepadGlyph'
import { OverPane, type PaneBox } from './GamepadOverPane'
import { DISC_RADIUS, pillAnchor, type WheelPhase } from './gamepad-wheel-liquid'
import { wheelSectors } from './gamepad-wheel-sectors'
import { useWheelLiquid } from './use-wheel-liquid'

const WIDTH = 640
const HEIGHT = 360
// Smaller than the disc, so the shadow's own outline never shows when the disc is drawn in.
const SHADOW_SIZE = (DISC_RADIUS - 8) * 2
const SIDE_TRANSFORM = {
  '-1': 'translate(-100%, -50%)',
  0: 'translate(-50%, -50%)',
  1: 'translate(0, -50%)'
}
const PILL = 'absolute flex h-9 max-w-40 items-center rounded-full border px-4 text-sm font-medium'

export function GamepadWheel({
  commands,
  slot,
  phase,
  target,
  box
}: {
  commands: readonly TerminalQuickCommand[]
  slot: number | null
  phase: WheelPhase
  /** Title of the terminal that will take the command. */
  target: string
  box: PaneBox
}): React.JSX.Element {
  const t = useTranslate()
  const goo = useId()
  const sectors = wheelSectors(commands.length)
  const ref = useWheelLiquid({ sectors, slot, phase })
  const chosen = slot === null ? undefined : commands[slot]
  const leaves = phase === 'sent' || phase === 'dismissed'
  const pills = commands.map((command, index) => {
    const { x, y, side } = pillAnchor(sectors.indexOf(index), sectors.length)
    return { command, index, style: { left: x, top: y, transform: SIDE_TRANSFORM[side] } }
  })
  return (
    <OverPane box={box}>
      <div
        ref={ref}
        className={cn(
          'absolute transition-opacity duration-150 starting:opacity-0',
          leaves && 'opacity-0',
          phase === 'sent' && 'delay-100'
        )}
      >
        {pills.map(({ command, index, style }) => (
          <span
            key={command.id}
            data-wheel-pill={index}
            data-wheel-surface
            className={cn(PILL, 'border-border bg-popover text-transparent shadow-floating')}
            style={style}
            aria-hidden
          >
            <span className="truncate">{command.label}</span>
          </span>
        ))}
        <svg
          viewBox={`${-WIDTH / 2} ${-HEIGHT / 2} ${WIDTH} ${HEIGHT}`}
          width={WIDTH}
          height={HEIGHT}
          className="absolute max-w-none -translate-1/2"
          aria-hidden
        >
          <filter
            id={goo}
            filterUnits="userSpaceOnUse"
            x={-WIDTH / 2}
            y={-HEIGHT / 2}
            width={WIDTH}
            height={HEIGHT}
            colorInterpolationFilters="sRGB"
          >
            <feGaussianBlur in="SourceGraphic" stdDeviation="7" result="blur" />
            <feColorMatrix
              in="blur"
              values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 20 -9"
              result="liquid"
            />
            <feComposite in="SourceGraphic" in2="liquid" operator="over" />
          </filter>
          <g filter={`url(#${goo})`} className="fill-primary">
            <rect data-wheel-drop />
            <path data-wheel-strand />
          </g>
        </svg>
        {pills.map(({ command, index, style }) => (
          <span
            key={command.id}
            data-wheel-pill={index}
            className={cn(
              PILL,
              'border-transparent data-filled:text-primary-foreground',
              phase === 'loaded' ? 'text-muted-foreground' : 'text-popover-foreground'
            )}
            style={style}
          >
            <span className="truncate">{command.label}</span>
          </span>
        ))}
        <div
          className="absolute -translate-1/2 rounded-full shadow-floating"
          style={{ width: SHADOW_SIZE, height: SHADOW_SIZE }}
        />
        <svg
          viewBox={`${-WIDTH / 2} ${-HEIGHT / 2} ${WIDTH} ${HEIGHT}`}
          width={WIDTH}
          height={HEIGHT}
          className="absolute max-w-none -translate-1/2"
          aria-hidden
        >
          <path data-wheel-disc className="fill-popover stroke-border" />
          <path
            data-wheel-edge
            className="fill-none stroke-primary"
            strokeWidth="3"
            strokeLinecap="round"
          />
        </svg>
        <div className="absolute flex h-34 w-36 -translate-1/2 flex-col items-center text-center">
          <p className="flex h-4 max-w-full items-center gap-1 text-xs text-muted-foreground">
            {target ? (
              <>
                <SquareTerminal className="size-3 shrink-0" aria-hidden />
                <span className="truncate">{target}</span>
              </>
            ) : null}
          </p>
          <div className="flex flex-1 items-center">
            {chosen ? (
              <p
                key={chosen.id}
                className="line-clamp-3 text-sm font-medium text-balance break-words transition-opacity duration-150 starting:opacity-0"
              >
                {getTerminalQuickCommandBody(chosen)}
              </p>
            ) : (
              <p className="flex items-center gap-2 text-sm">
                <GamepadGlyph name="L" />
                {t('gamepad.wheel.choose', 'Flick to choose')}
              </p>
            )}
          </div>
          <p className="flex h-5 items-center gap-1.5 text-xs text-muted-foreground">
            {chosen ? (
              <>
                <GamepadGlyph name="A" primary />
                {t('gamepad.action.send', 'Send')}
                <span className="w-1" />
                <GamepadGlyph name="B" />
                {t('gamepad.action.cancel', 'Cancel')}
              </>
            ) : null}
          </p>
        </div>
      </div>
    </OverPane>
  )
}
