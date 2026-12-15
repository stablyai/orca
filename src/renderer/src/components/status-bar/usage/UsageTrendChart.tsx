import React, { useId, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import {
  USAGE_TREND_RANGE_MINUTES,
  type UsageWindowTrend
} from '../../../../../shared/agent-usage/display/usage-trend'
import { UsageTrendAxisLabels, usageTrendDayTicks } from './UsageTrendAxisLabels'
import {
  UsageTrendResetMarkers,
  UsageTrendResetTooltip,
  type UsageTrendResetHover
} from './UsageTrendResetMarkers'

const VB_H = 120
const PAD_L = 28
const PAD_R = 8
const PAD_T = 10
const PAD_B = 20
const PLOT_H = VB_H - PAD_T - PAD_B
const SERIES_STROKE = [
  'stroke-chart-1',
  'stroke-chart-3',
  'stroke-chart-4',
  'stroke-chart-5'
] as const
const SERIES_DOT = ['bg-chart-1', 'bg-chart-3', 'bg-chart-4', 'bg-chart-5'] as const
const SERIES_FILL = ['fill-chart-1', 'fill-chart-3', 'fill-chart-4', 'fill-chart-5'] as const

export function fmtUsageAxisTime(tMs: number, windowMinutes: number, compact = false): string {
  const d = new Date(tMs)
  return windowMinutes <= 360
    ? d.toLocaleTimeString(
        [],
        compact ? { hour: 'numeric' } : { hour: 'numeric', minute: '2-digit' }
      )
    : d.toLocaleDateString([], { weekday: 'short' })
}

export function fmtUsageTipTime(tMs: number, windowMinutes: number): string {
  const d = new Date(tMs)
  return windowMinutes <= 360
    ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })
}

export function UsageChartGrid({
  ticks,
  yOf,
  vbW = 320
}: {
  ticks: readonly number[]
  yOf: (v: number) => number
  vbW?: number
}): React.JSX.Element {
  return (
    <>
      {ticks.map((tick) => {
        const y = yOf(tick)
        return (
          <g key={tick}>
            <line
              x1={PAD_L}
              y1={y}
              x2={vbW - PAD_R}
              y2={y}
              strokeWidth={1}
              className="stroke-border/60"
            />
            <text
              x={PAD_L - 4}
              y={y + 3}
              textAnchor="end"
              fontSize={9}
              className="fill-muted-foreground tabular-nums"
            >
              {tick}%
            </text>
          </g>
        )
      })}
    </>
  )
}

export function UsageTrendChart({
  trend,
  display,
  wide = false,
  highlightedAccountId = null,
  ariaLabel
}: {
  trend: UsageWindowTrend
  display: UsagePercentageDisplay
  wide?: boolean
  highlightedAccountId?: string | null
  ariaLabel: string
}): React.JSX.Element {
  const t = useTranslate()
  const gradId = useId()
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const [hoverReset, setHoverReset] = useState<UsageTrendResetHover | null>(null)
  const vbW = wide ? 540 : 280
  const plotW = vbW - PAD_L - PAD_R
  const spanMs = Math.max(1, trend.endMs - trend.startMs)
  const xOf = (tMs: number): number =>
    +(PAD_L + Math.max(0, Math.min(1, (tMs - trend.startMs) / spanMs)) * plotW).toFixed(1)
  const yOf = (pct: number): number =>
    +(PAD_T + (1 - Math.max(0, Math.min(100, pct)) / 100) * PLOT_H).toFixed(1)

  const allPoints = trend.samples
  const pooledSamples = trend.samples.flatMap((s) =>
    s.pooled === null ? [] : [{ tMs: s.tMs, pooled: s.pooled }]
  )
  const pathOf = (pts: readonly { tMs: number; pooled: number }[]): string =>
    pts.map((s, i) => `${i === 0 ? 'M' : 'L'}${xOf(s.tMs)} ${yOf(s.pooled)}`).join(' ')
  const solidPath = pathOf(pooledSamples)
  const firstSolid = pooledSamples[0]
  const lastSolid = pooledSamples.at(-1)
  const areaPath =
    pooledSamples.length > 1 && lastSolid && firstSolid
      ? `${solidPath} L${xOf(lastSolid.tMs)} ${yOf(0)} L${xOf(firstSolid.tMs)} ${yOf(0)} Z`
      : ''
  const nowX = xOf(trend.nowMs)
  const hoveredReset = hoverReset ? (trend.resets[hoverReset.index] ?? null) : null
  const hovered = hoverIdx !== null && !hoveredReset ? (allPoints[hoverIdx] ?? null) : null
  const hoveredX = hovered ? xOf(hovered.tMs) : null
  const unit =
    display === 'remaining'
      ? t('auto.components.status.bar.UsageDetails.leftSuffix', 'left')
      : t('auto.components.status.bar.UsageDetails.usedSuffix', 'used')

  return (
    <div className="relative w-full">
      <svg
        viewBox={`0 0 ${vbW} ${VB_H}`}
        role="img"
        aria-label={ariaLabel}
        className="h-[120px] w-full select-none overflow-visible"
        onMouseMove={(e) => {
          if (allPoints.length === 0) {
            return
          }
          const ctm = e.currentTarget.getScreenCTM()
          const rect = ctm ? null : e.currentTarget.getBoundingClientRect()
          if (!ctm && (!rect || rect.width <= 0)) {
            return
          }
          const svgX = ctm
            ? new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse()).x
            : ((e.clientX - rect!.left) / rect!.width) * vbW
          let best = 0
          let bestD = Number.POSITIVE_INFINITY
          for (let i = 0; i < allPoints.length; i += 1) {
            const d = Math.abs(xOf(allPoints[i].tMs) - svgX)
            if (d < bestD) {
              bestD = d
              best = i
            }
          }
          setHoverIdx(best)
        }}
        onMouseLeave={() => setHoverIdx(null)}
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--chart-2)" stopOpacity="0.22" />
            <stop offset="100%" stopColor="var(--chart-2)" stopOpacity="0.02" />
          </linearGradient>
        </defs>
        <UsageChartGrid ticks={[0, 50, 100]} yOf={yOf} vbW={vbW} />
        <line
          x1={nowX}
          y1={PAD_T}
          x2={nowX}
          y2={PAD_T + PLOT_H}
          strokeWidth={1}
          strokeDasharray="2 2"
          className="stroke-border"
        />
        {areaPath ? <path d={areaPath} fill={`url(#${gradId})`} /> : null}
        {trend.accountOrder.length > 1 && highlightedAccountId !== null && trend.samples.length > 1
          ? trend.accountOrder.map((acct, idx) => {
              if (acct.id !== highlightedAccountId) {
                return null
              }
              const d = trend.samples
                .flatMap((s) => {
                  const value = s.perAccount.find((a) => a.id === acct.id)?.value
                  return value === undefined ? [] : [`${xOf(s.tMs)} ${yOf(value)}`]
                })
                .map((point, i) => `${i === 0 ? 'M' : 'L'}${point}`)
                .join(' ')
              return (
                <path
                  key={acct.id}
                  d={d}
                  fill="none"
                  strokeWidth={1.5}
                  className={SERIES_STROKE[idx % SERIES_STROKE.length]}
                />
              )
            })
          : null}
        {solidPath ? (
          <path d={solidPath} fill="none" strokeWidth={2} className="stroke-chart-2" />
        ) : null}
        {lastSolid ? (
          <circle
            cx={xOf(lastSolid.tMs)}
            cy={yOf(lastSolid.pooled)}
            r={3}
            strokeWidth={1.5}
            className="fill-chart-2 stroke-popover"
          />
        ) : null}
        <UsageTrendResetMarkers
          resets={trend.resets}
          xOf={xOf}
          yOf={yOf}
          fillClassOf={(accountId) =>
            trend.accountOrder.length > 1
              ? SERIES_FILL[
                  Math.max(
                    0,
                    trend.accountOrder.findIndex((a) => a.id === accountId)
                  ) % SERIES_FILL.length
                ]
              : 'fill-chart-2'
          }
          hovered={hoverReset}
          onHover={setHoverReset}
        />
        {hovered && hoveredX !== null ? (
          <>
            <line
              x1={hoveredX}
              y1={PAD_T}
              x2={hoveredX}
              y2={PAD_T + PLOT_H}
              strokeWidth={1}
              className="stroke-foreground/40"
            />
            {hovered.pooled !== null ? (
              <circle
                cx={hoveredX}
                cy={yOf(hovered.pooled)}
                r={3.5}
                strokeWidth={1.5}
                className="fill-chart-2 stroke-popover"
              />
            ) : null}
          </>
        ) : null}
        <UsageTrendAxisLabels
          ticks={usageTrendDayTicks(trend.startMs, trend.endMs).map((tMs) => ({
            x: xOf(tMs),
            label: fmtUsageAxisTime(tMs, USAGE_TREND_RANGE_MINUTES)
          }))}
          nowLabel={t('auto.components.status.bar.UsageDetails.axisNow', 'Now')}
          left={PAD_L}
          right={vbW - PAD_R}
          plotBottom={PAD_T + PLOT_H}
          y={VB_H - 4}
        />
      </svg>

      {hoveredReset && hoverReset ? (
        <UsageTrendResetTooltip
          reset={hoveredReset}
          time={fmtUsageTipTime(hoveredReset.tMs, USAGE_TREND_RANGE_MINUTES)}
          hover={hoverReset}
        />
      ) : null}
      {hovered ? (
        <div
          className="pointer-events-none absolute top-1 z-20 min-w-[150px] rounded-md border border-border bg-popover px-2 py-1.5 text-[11px] text-popover-foreground shadow-md"
          style={hoveredX !== null && hoveredX > vbW * 0.55 ? { left: 6 } : { right: 6 }}
        >
          <div className="mb-1 font-medium">
            {fmtUsageTipTime(hovered.tMs, USAGE_TREND_RANGE_MINUTES)}
          </div>
          <div className="space-y-0.5 tabular-nums">
            {hovered.pooled !== null ? (
              <div className="flex items-center justify-between gap-3">
                <span className="text-muted-foreground">
                  {trend.accountOrder.length > 1
                    ? t('auto.components.status.bar.UsageDetails.pooledLabel', 'Pooled')
                    : t('auto.components.status.bar.UsageDetails.usageLabel', 'Usage')}
                </span>
                <span className="font-medium">
                  {hovered.pooled}% {unit}
                </span>
              </div>
            ) : null}
            {trend.accountOrder.length > 1 &&
              hovered.perAccount.map((item) => (
                <div key={item.id} className="flex items-center justify-between gap-3">
                  <span className="flex min-w-0 items-center gap-1.5 truncate text-muted-foreground">
                    <span
                      className={`inline-block size-1.5 shrink-0 rounded-full ${
                        SERIES_DOT[
                          Math.max(
                            0,
                            trend.accountOrder.findIndex((a) => a.id === item.id)
                          ) % SERIES_DOT.length
                        ]
                      }`}
                    />
                    <span className="truncate">{item.label}</span>
                  </span>
                  <span>{item.value}%</span>
                </div>
              ))}
          </div>
        </div>
      ) : null}
    </div>
  )
}
