import React, { useId } from 'react'
import { cn } from '@/lib/class-names'
import type { UsagePercentageDisplay } from '#shared/agent-usage/display/usage-percentage-display'
import type { AccountWindowPool } from '#shared/agent-usage/display/weekly-account-pool'
import {
  findRingSegmentAtPoint,
  USAGE_ACCOUNT_CHART_STROKE,
  usageAccountColorIndex
} from './usage-trend-series'

const DEFAULT_RING_SIZE = 60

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
  accountRowIds,
  accountLabelsById,
  highlightedAccountId = null,
  onHoverAccount,
  onHoverPaceTick,
  centerCaption,
  emptyLabel = '—',
  ariaLabel
}: {
  pool: AccountWindowPool | null
  display: UsagePercentageDisplay
  size?: number
  failed?: boolean
  pulse?: boolean
  accountRowIds?: readonly string[]
  accountLabelsById?: ReadonlyMap<string, string>
  highlightedAccountId?: string | null
  onHoverAccount?: (accountId: string | null) => void
  onHoverPaceTick?: (hovered: boolean) => void
  centerCaption?: string
  /** Stands in the center without a pool. */
  emptyLabel?: string
  ariaLabel?: string
}): React.JSX.Element {
  const stripeId = useId()
  const center = size / 2
  const strokeWidth = size >= 100 ? 10 : 6
  const radius = center - Math.ceil(strokeWidth / 2) - 2
  const tickReach = size >= 100 ? 7 : 5
  const fontSize = size >= 100 ? 22 : 12
  const caption = pool && size >= 100 ? centerCaption : undefined
  const textOffsetY = caption ? 3 : size >= 100 ? 7 : 4

  const useAccountPalette = Boolean(accountRowIds && accountRowIds.length > 1)
  const singleStrokeClass = USAGE_ACCOUNT_CHART_STROKE[0]
  const atLimit = pool !== null && pool.pooledRemainingPercent <= 0.5
  const centerLabel = pool ? `${Math.round(pool.displayedPercent)}%` : emptyLabel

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

  const handlePointerMove = (event: React.MouseEvent<SVGSVGElement>): void => {
    if (!onHoverAccount || !pool || pool.segments.length === 0) {
      return
    }
    const ctm = event.currentTarget.getScreenCTM()
    const rect = ctm ? null : event.currentTarget.getBoundingClientRect()
    if (!ctm && (!rect || rect.width <= 0 || rect.height <= 0)) {
      return
    }
    const pt = ctm
      ? new DOMPoint(event.clientX, event.clientY).matrixTransform(ctm.inverse())
      : {
          x: ((event.clientX - rect!.left) / rect!.width) * size,
          y: ((event.clientY - rect!.top) / rect!.height) * size
        }
    const hitId = findRingSegmentAtPoint(
      pool.segments,
      pt.x - center,
      pt.y - center,
      Math.max(0, radius - strokeWidth / 2 - 4),
      radius + strokeWidth / 2 + 4
    )
    onHoverAccount(hitId)
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label={ariaLabel}
      className="block shrink-0"
      onMouseMove={onHoverAccount ? handlePointerMove : undefined}
      onMouseLeave={onHoverAccount ? () => onHoverAccount(null) : undefined}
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
        ? pool.segments.map((segment, idx) => {
            const segStroke = useAccountPalette
              ? USAGE_ACCOUNT_CHART_STROKE[
                  usageAccountColorIndex(segment.id, accountRowIds ?? [], idx)
                ]
              : singleStrokeClass
            const baseOpacity = segment.stale ? 0.35 : 1
            const emphasized = highlightedAccountId === segment.id
            // Why: hover shows the account's full color even when its reading is stale.
            const opacity = emphasized ? 1 : highlightedAccountId === null ? baseOpacity : 0.15
            // Why: the ring keeps 2px of slack outside the stroke, so +4 widens it without clipping.
            const segmentStyle = emphasized
              ? { opacity, strokeWidth: strokeWidth + 4 }
              : { opacity }
            const handleSegmentKeyDown = (event: React.KeyboardEvent<SVGElement>): void => {
              if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') {
                return
              }
              const svg = event.currentTarget.ownerSVGElement
              if (!svg) {
                return
              }
              const nodes = [...svg.querySelectorAll<SVGElement>('[data-pool-segment][tabindex]')]
              if (nodes.length <= 1) {
                return
              }
              event.preventDefault()
              event.stopPropagation()
              const pos = nodes.indexOf(event.currentTarget)
              const delta = event.key === 'ArrowRight' ? 1 : -1
              nodes[(pos + delta + nodes.length) % nodes.length]?.focus()
            }
            const interactiveProps = onHoverAccount
              ? {
                  tabIndex: 0,
                  'aria-label': accountLabelsById?.get(segment.id) ?? segment.id,
                  onFocus: () => onHoverAccount(segment.id),
                  onBlur: () => onHoverAccount(null),
                  onKeyDown: handleSegmentKeyDown
                }
              : {}
            return segment.endDeg - segment.startDeg >= 359.9 ? (
              <circle
                key={segment.id}
                data-pool-segment={segment.id}
                cx={center}
                cy={center}
                r={radius}
                strokeWidth={strokeWidth}
                fill="none"
                className={cn(
                  segStroke,
                  'transition-[opacity,stroke-width] duration-200 motion-reduce:transition-none',
                  onHoverAccount && 'cursor-pointer outline-none focus-visible:stroke-[12]'
                )}
                style={segmentStyle}
                {...interactiveProps}
              />
            ) : (
              <path
                key={segment.id}
                data-pool-segment={segment.id}
                d={arcPath(segment.startDeg, segment.endDeg, center, radius)}
                strokeWidth={strokeWidth}
                fill="none"
                className={cn(
                  segStroke,
                  'transition-[opacity,stroke-width] duration-200 motion-reduce:transition-none',
                  onHoverAccount && 'cursor-pointer outline-none focus-visible:stroke-[12]'
                )}
                style={segmentStyle}
                {...interactiveProps}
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
              <>
                <line
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  strokeWidth={size >= 100 ? 2 : 1.5}
                  className="stroke-foreground"
                />
                {onHoverPaceTick ? (
                  <line
                    data-usage-pace-tick
                    x1={x1}
                    y1={y1}
                    x2={x2}
                    y2={y2}
                    strokeWidth={8}
                    stroke="transparent"
                    pointerEvents="stroke"
                    onMouseEnter={() => onHoverPaceTick(true)}
                    onMouseLeave={() => onHoverPaceTick(false)}
                    onMouseMove={(event) => {
                      // Why: the tick sits on the ring, so it must win over segment hover.
                      event.stopPropagation()
                      onHoverAccount?.(null)
                    }}
                  />
                ) : null}
              </>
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
      {caption ? (
        <text
          x={center}
          y={center + 18}
          textAnchor="middle"
          fontSize={11}
          className="fill-muted-foreground"
        >
          {caption}
        </text>
      ) : null}
    </svg>
  )
}
