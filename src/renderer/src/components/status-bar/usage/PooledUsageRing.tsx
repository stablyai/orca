import React, { useId } from 'react'
import { cn } from '@/lib/class-names'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import type { AccountWindowPool } from '../../../../../shared/agent-usage/display/weekly-account-pool'
import { getUsageHealthTone, type UsageHealthTone } from './usage-health-tone'

const DEFAULT_RING_SIZE = 60

const RING_STROKE_CLASS: Record<UsageHealthTone, string> = {
  healthy: 'stroke-emerald-600 dark:stroke-emerald-500',
  warning: 'stroke-yellow-600 dark:stroke-yellow-500',
  urgent: 'stroke-red-500'
}

function polar(deg: number, center: number, radius: number): [number, number] {
  const rad = ((deg - 90) * Math.PI) / 180
  return [
    +(center + radius * Math.cos(rad)).toFixed(2),
    +(center + radius * Math.sin(rad)).toFixed(2)
  ]
}

function arcPath(startDeg: number, endDeg: number, center: number, radius: number): string {
  const [sx, sy] = polar(startDeg, center, radius)
  const [ex, ey] = polar(endDeg, center, radius)
  const largeArc = endDeg - startDeg > 180 ? 1 : 0
  return `M${sx} ${sy} A${radius} ${radius} 0 ${largeArc} 1 ${ex} ${ey}`
}

export function PooledUsageRing({
  pool,
  display,
  size = DEFAULT_RING_SIZE,
  failed = false,
  pulse = false,
  highlightedAccountId = null,
  ariaLabel
}: {
  pool: AccountWindowPool | null
  display: UsagePercentageDisplay
  size?: number
  failed?: boolean
  pulse?: boolean
  highlightedAccountId?: string | null
  ariaLabel?: string
}): React.JSX.Element {
  const stripeId = useId()
  const center = size / 2
  const strokeWidth = size >= 100 ? 10 : 6
  const radius = center - Math.ceil(strokeWidth / 2) - 2
  const tickReach = size >= 100 ? 7 : 5
  const fontSize = size >= 100 ? 22 : 12
  const textOffsetY = size >= 100 ? 7 : 4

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
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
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
              <rect width="2" height="4" className="fill-status-warning" />
            </pattern>
          </defs>
          <circle
            cx={center}
            cy={center}
            r={radius}
            stroke={`url(#${stripeId})`}
            strokeWidth={strokeWidth}
            fill="none"
          />
        </>
      ) : (
        <circle
          cx={center}
          cy={center}
          r={radius}
          strokeWidth={strokeWidth}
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
                cx={center}
                cy={center}
                r={radius}
                strokeWidth={strokeWidth}
                fill="none"
                className={toneClass}
                style={{ opacity }}
              />
            ) : (
              <path
                key={segment.id}
                data-pool-segment={segment.id}
                d={arcPath(segment.startDeg, segment.endDeg, center, radius)}
                strokeWidth={strokeWidth}
                fill="none"
                className={toneClass}
                style={{ opacity }}
              />
            )
          })
        : null}

      {separatorAngles.map((angle) => {
        const [x1, y1] = polar(angle, center, radius - strokeWidth / 2 - 0.5)
        const [x2, y2] = polar(angle, center, radius + strokeWidth / 2 + 0.5)
        return (
          <line
            key={`sep-${angle}`}
            x1={x1}
            y1={y1}
            x2={x2}
            y2={y2}
            strokeWidth={size >= 100 ? 1.5 : 1}
            className="stroke-popover"
          />
        )
      })}

      {paceTickDeg !== null
        ? (() => {
            const [x1, y1] = polar(paceTickDeg, center, radius - tickReach)
            const [x2, y2] = polar(paceTickDeg, center, radius + tickReach)
            return (
              <line
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                strokeWidth={size >= 100 ? 2 : 1.5}
                className="stroke-foreground"
              />
            )
          })()
        : null}

      <text
        x={center}
        y={center + textOffsetY}
        textAnchor="middle"
        fontSize={fontSize}
        fontWeight={600}
        className={cn('tabular-nums', atLimit ? 'fill-destructive' : 'fill-foreground')}
      >
        {centerLabel}
      </text>
    </svg>
  )
}
