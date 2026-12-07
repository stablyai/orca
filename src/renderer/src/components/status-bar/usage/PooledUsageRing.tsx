import React, { useId } from 'react'
import { cn } from '@/lib/class-names'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import type { AccountWindowPool } from '../../../../../shared/agent-usage/display/weekly-account-pool'
import { getUsageHealthTone, type UsageHealthTone } from './usage-health-tone'

const RING_SIZE = 60
const CENTER = RING_SIZE / 2
const RADIUS = CENTER - 5
const STROKE_WIDTH = 6

const RING_STROKE_CLASS: Record<UsageHealthTone, string> = {
  healthy: 'stroke-emerald-600 dark:stroke-emerald-500',
  warning: 'stroke-yellow-600 dark:stroke-yellow-500',
  urgent: 'stroke-red-500'
}

function polar(deg: number, radius = RADIUS): [number, number] {
  const rad = ((deg - 90) * Math.PI) / 180
  return [
    +(CENTER + radius * Math.cos(rad)).toFixed(2),
    +(CENTER + radius * Math.sin(rad)).toFixed(2)
  ]
}

function arcPath(startDeg: number, endDeg: number): string {
  const [sx, sy] = polar(startDeg)
  const [ex, ey] = polar(endDeg)
  const largeArc = endDeg - startDeg > 180 ? 1 : 0
  return `M${sx} ${sy} A${RADIUS} ${RADIUS} 0 ${largeArc} 1 ${ex} ${ey}`
}

export function PooledUsageRing({
  pool,
  display,
  failed = false,
  pulse = false,
  highlightedAccountId = null,
  ariaLabel
}: {
  pool: AccountWindowPool | null
  display: UsagePercentageDisplay
  failed?: boolean
  pulse?: boolean
  highlightedAccountId?: string | null
  ariaLabel?: string
}): React.JSX.Element {
  const stripeId = useId()
  const toneClass = pool ? RING_STROKE_CLASS[getUsageHealthTone(pool.pooledUsedPercent)] : ''
  const atLimit = pool !== null && pool.pooledRemainingPercent <= 0.5
  const centerLabel = pool ? `${Math.round(pool.displayedPercent)}%` : '—'

  const separatorAngles: number[] = []
  if (pool && pool.segments.length > 1) {
    for (let i = 1; i < pool.segments.length; i += 1) {
      separatorAngles.push(pool.segments[i].startDeg)
    }
    const lastEnd = pool.segments.at(-1)?.endDeg ?? 0
    if (lastEnd >= 359.9) {
      separatorAngles.push(0)
    }
  }

  const paceTickDeg =
    pool && pool.meanElapsedShare !== null
      ? display === 'remaining'
        ? 360 * (1 - pool.meanElapsedShare)
        : 360 * pool.meanElapsedShare
      : null

  return (
    <svg
      width={RING_SIZE}
      height={RING_SIZE}
      viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
      role="img"
      aria-label={ariaLabel}
      className="shrink-0"
    >
      {failed ? (
        <>
          <defs>
            <pattern
              id={stripeId}
              width="4"
              height="4"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(45)"
            >
              <rect width="2" height="4" className="fill-amber-600 dark:fill-amber-500" />
            </pattern>
          </defs>
          <circle
            cx={CENTER}
            cy={CENTER}
            r={RADIUS}
            stroke={`url(#${stripeId})`}
            strokeWidth={STROKE_WIDTH}
            fill="none"
          />
        </>
      ) : (
        <circle
          cx={CENTER}
          cy={CENTER}
          r={RADIUS}
          strokeWidth={STROKE_WIDTH}
          fill="none"
          className={cn(
            'stroke-foreground/10',
            pulse && 'animate-pulse motion-reduce:animate-none'
          )}
        />
      )}

      {pool
        ? pool.segments.map((segment) => {
            const baseOpacity = segment.stale ? 0.35 : 1
            const opacity =
              highlightedAccountId === null
                ? baseOpacity
                : highlightedAccountId === segment.id
                  ? baseOpacity
                  : 0.25
            return segment.endDeg - segment.startDeg >= 359.9 ? (
              <circle
                key={segment.id}
                data-pool-segment={segment.id}
                cx={CENTER}
                cy={CENTER}
                r={RADIUS}
                strokeWidth={STROKE_WIDTH}
                fill="none"
                className={toneClass}
                style={{ opacity }}
              />
            ) : (
              <path
                key={segment.id}
                data-pool-segment={segment.id}
                d={arcPath(segment.startDeg, segment.endDeg)}
                strokeWidth={STROKE_WIDTH}
                fill="none"
                className={toneClass}
                style={{ opacity }}
              />
            )
          })
        : null}

      {separatorAngles.map((angle) => {
        const [x1, y1] = polar(angle, RADIUS - STROKE_WIDTH / 2 - 0.5)
        const [x2, y2] = polar(angle, RADIUS + STROKE_WIDTH / 2 + 0.5)
        return (
          <line
            key={`sep-${angle}`}
            x1={x1}
            y1={y1}
            x2={x2}
            y2={y2}
            strokeWidth={1}
            className="stroke-popover"
          />
        )
      })}

      {paceTickDeg !== null
        ? (() => {
            const [x1, y1] = polar(paceTickDeg, RADIUS - 5)
            const [x2, y2] = polar(paceTickDeg, RADIUS + 5)
            return (
              <line
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                strokeWidth={1.5}
                className="stroke-foreground"
              />
            )
          })()
        : null}

      <text
        x={CENTER}
        y={CENTER + 4}
        textAnchor="middle"
        fontSize={12}
        fontWeight={600}
        className={cn('tabular-nums', atLimit ? 'fill-red-500' : 'fill-foreground')}
      >
        {centerLabel}
      </text>
    </svg>
  )
}
