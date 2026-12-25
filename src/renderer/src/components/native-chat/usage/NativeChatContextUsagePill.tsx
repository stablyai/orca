import { cn } from '@/lib/class-names'
import { formatContextPercent } from './native-chat-context-usage-presentation'

const RING_SIZE = 16
const RING_STROKE = 2
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS
/** Eight dashes around the ring, each as long as its gap. */
const PENDING_DASH = RING_CIRCUMFERENCE / 16

export const CONTEXT_USAGE_PILL_CLASS =
  'flex h-7 items-center justify-center gap-1 rounded-md px-1.5 pointer-coarse:h-11 pointer-coarse:min-w-11'

/** The ring and its percentage; null percentage draws the pending state. */
export function NativeChatContextUsagePillContent({
  percentage
}: {
  percentage: number | null
}): React.JSX.Element {
  const filled = Math.min(Math.max(percentage ?? 0, 0), 100)
  const circle = {
    cx: RING_SIZE / 2,
    cy: RING_SIZE / 2,
    r: RING_RADIUS,
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: RING_STROKE
  }
  return (
    <>
      <svg
        width={RING_SIZE}
        height={RING_SIZE}
        viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
        aria-hidden="true"
        className="shrink-0 -rotate-90"
      >
        {percentage === null ? (
          <circle {...circle} strokeDasharray={PENDING_DASH} className="opacity-60" />
        ) : (
          <>
            <circle {...circle} className="opacity-25" />
            <circle
              {...circle}
              strokeLinecap="round"
              strokeDasharray={RING_CIRCUMFERENCE}
              strokeDashoffset={RING_CIRCUMFERENCE * (1 - filled / 100)}
            />
          </>
        )}
      </svg>
      {/* A fixed minimum, so 9.9% becoming 10.0% doesn't shift the toolbar. */}
      <span data-composer-label className="min-w-9 text-right text-xs tabular-nums">
        {percentage === null ? '\u2014' : `${formatContextPercent(percentage)}%`}
      </span>
    </>
  )
}

/** Holds the pill's place, at the same width in every toolbar layout. */
export function NativeChatContextUsagePlaceholder(): React.JSX.Element {
  return (
    <span aria-hidden className={cn(CONTEXT_USAGE_PILL_CLASS, 'invisible')}>
      <NativeChatContextUsagePillContent percentage={0} />
    </span>
  )
}
