import React, { useId, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { UsagePercentageDisplay } from '#shared/agent-usage/display/usage-percentage-display'
import {
  USAGE_TREND_RANGE_MINUTES,
  type UsageWindowTrend
} from '#shared/agent-usage/display/usage-trend'
import {
  buildUsageTrendAccountLines,
  USAGE_ACCOUNT_CHART_DOT,
  USAGE_ACCOUNT_CHART_FILL,
  USAGE_ACCOUNT_CHART_STROKE,
  type UsageTrendPoint
} from './usage-trend-series'
import { UsageTrendAxisLabels, usageTrendDayTicks } from './UsageTrendAxisLabels'
import {
  UsageTrendResetMarkers,
  UsageTrendResetTooltip,
  type UsageTrendResetHover
} from './UsageTrendResetMarkers'

const VB_H = 150
const PAD_L = 28
const PAD_R = 8
const PAD_T = 10
const PAD_B = 20
const PLOT_H = VB_H - PAD_T - PAD_B

export function fmtUsageAxisTime(tMs: number, windowMinutes: number, compact = false): string {
  const d = new Date(tMs)
  // Why: windows up to a day (5h, daily quotas) read better as times than as weekdays.
  return windowMinutes <= 1440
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

/** Chart frame with axes and no data, so an agent without a reading keeps the selected chart view. */
export function UsageEmptyChart({
  pulse = false,
  ariaLabel
}: {
  pulse?: boolean
  ariaLabel: string
}): React.JSX.Element {
  const vbW = 400
  const yOf = (pct: number): number => PAD_T + (1 - pct / 100) * PLOT_H
  return (
    <svg
      viewBox={`0 0 ${vbW} ${VB_H}`}
      role="img"
      aria-label={ariaLabel}
      className={cn(
        'block h-[150px] w-full select-none overflow-visible',
        pulse && 'animate-pulse motion-reduce:animate-none'
      )}
    >
      <UsageChartGrid ticks={[0, 50, 100]} yOf={yOf} vbW={vbW} />
    </svg>
  )
}

export function UsageTrendChart({
  trend,
  display,
  accountRowIds,
  pausedAccountIds,
  highlightedAccountId = null,
  onHoverAccount,
  ariaLabel
}: {
  trend: UsageWindowTrend
  display: UsagePercentageDisplay
  accountRowIds?: readonly string[]
  pausedAccountIds?: ReadonlySet<string>
  highlightedAccountId?: string | null
  onHoverAccount?: (accountId: string | null) => void
  ariaLabel: string
}): React.JSX.Element {
  const t = useTranslate()
  const gradId = useId()
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const [hoverReset, setHoverReset] = useState<UsageTrendResetHover | null>(null)
  const vbW = 400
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
  const pointsPath = (pts: readonly UsageTrendPoint[]): string =>
    pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${xOf(p.tMs)} ${yOf(p.value)}`).join(' ')
  const resolvedRowIds = accountRowIds ?? trend.accountOrder.map((a) => a.id)
  const accountLines = buildUsageTrendAccountLines(trend, resolvedRowIds)
  const highlightedLine = accountLines.find((line) => line.id === highlightedAccountId) ?? null
  const hasHighlight = highlightedLine !== null
  const isSingle = accountLines.length === 0
  const singlePaused =
    isSingle && resolvedRowIds.length === 1 && pausedAccountIds?.has(resolvedRowIds[0]) === true
  const mainStrokeClass = isSingle ? USAGE_ACCOUNT_CHART_STROKE[0] : 'stroke-foreground'
  const mainFillClass = isSingle ? USAGE_ACCOUNT_CHART_FILL[0] : 'fill-foreground'
  const solidPath = pathOf(pooledSamples)
  const firstSolid = pooledSamples[0]
  const lastSolid = pooledSamples.at(-1)
  const areaPath =
    pooledSamples.length > 1 && lastSolid && firstSolid
      ? `${solidPath} L${xOf(lastSolid.tMs)} ${yOf(0)} L${xOf(firstSolid.tMs)} ${yOf(0)} Z`
      : ''
  const nowX = xOf(trend.nowMs)
  const firstSample = trend.samples[0]
  const recordStartX = firstSample ? xOf(firstSample.tMs) : nowX
  const showRecordingSince = trend.isDayOne && firstSample !== undefined && recordStartX > PAD_L + 6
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
        className="block h-[150px] w-full select-none overflow-visible"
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
            <stop offset="0%" stopColor="var(--foreground)" stopOpacity="0.1" />
            <stop offset="100%" stopColor="var(--foreground)" stopOpacity="0.01" />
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
        {showRecordingSince ? (
          <line
            x1={recordStartX}
            y1={PAD_T}
            x2={recordStartX}
            y2={PAD_T + PLOT_H}
            strokeWidth={1}
            strokeDasharray="2 2"
            className="stroke-border/80"
          />
        ) : null}
        {accountLines.map((line) => {
          if (highlightedLine && line.id === highlightedLine.id) {
            return null
          }
          const isPaused = pausedAccountIds?.has(line.id) === true
          const opacity = hasHighlight ? 0.2 : isPaused ? 0.6 : 1
          return (
            <g
              key={line.id}
              data-usage-trend-account={line.id}
              data-paused={isPaused ? 'true' : undefined}
            >
              {line.solidPoints.length > 1 ? (
                <path
                  d={pointsPath(line.solidPoints)}
                  fill="none"
                  strokeWidth={1.25}
                  className={line.strokeClass}
                  style={{ opacity }}
                />
              ) : null}
            </g>
          )
        })}
        {solidPath ? (
          <path
            d={solidPath}
            fill="none"
            strokeWidth={2.5}
            className={mainStrokeClass}
            style={{ opacity: hasHighlight ? 0.45 : singlePaused ? 0.6 : 1 }}
          />
        ) : null}
        {highlightedLine ? (
          <g
            data-usage-trend-account={highlightedLine.id}
            data-usage-trend-highlighted="true"
            data-paused={pausedAccountIds?.has(highlightedLine.id) ? 'true' : undefined}
            style={pausedAccountIds?.has(highlightedLine.id) ? { opacity: 0.6 } : undefined}
          >
            {highlightedLine.solidPoints.length > 1 ? (
              <path
                d={pointsPath(highlightedLine.solidPoints)}
                fill="none"
                strokeWidth={2.25}
                className={highlightedLine.strokeClass}
              />
            ) : null}
          </g>
        ) : null}
        {lastSolid ? (
          <circle
            cx={xOf(lastSolid.tMs)}
            cy={yOf(lastSolid.pooled)}
            r={3}
            strokeWidth={1.5}
            className={`${mainFillClass} stroke-popover`}
            style={{ opacity: hasHighlight ? 0.45 : singlePaused ? 0.6 : 1 }}
          />
        ) : null}
        {/* Drawn apart from the lines, whose order changes as one is pointed at. */}
        {onHoverAccount
          ? accountLines.map((line) =>
              line.solidPoints.length > 1 ? (
                <path
                  key={line.id}
                  data-usage-trend-hit={line.id}
                  d={pointsPath(line.solidPoints)}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={10}
                  pointerEvents="stroke"
                  onMouseEnter={() => onHoverAccount(line.id)}
                  onMouseLeave={() => onHoverAccount(null)}
                />
              ) : null
            )
          : null}
        <UsageTrendResetMarkers
          resets={trend.resets}
          xOf={xOf}
          yOf={yOf}
          fillClassOf={(accountId) =>
            USAGE_ACCOUNT_CHART_FILL[
              accountLines.find((line) => line.id === accountId)?.colorIndex ?? 0
            ]
          }
          hovered={hoverReset}
          onHover={setHoverReset}
        />
        {hovered && hoveredX !== null ? (
          <g pointerEvents="none">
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
                className={`${mainFillClass} stroke-popover`}
              />
            ) : null}
          </g>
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
            {accountLines.length > 0 &&
              hovered.perAccount.map((item) => {
                const dotClass =
                  accountLines.find((line) => line.id === item.id)?.dotClass ??
                  USAGE_ACCOUNT_CHART_DOT[0]
                return (
                  <div key={item.id} className="flex items-center justify-between gap-3">
                    <span className="flex min-w-0 items-center gap-1.5 truncate text-muted-foreground">
                      <span className={`inline-block size-1.5 shrink-0 rounded-full ${dotClass}`} />
                      <span className="truncate">{item.label}</span>
                    </span>
                    <span>{item.value}%</span>
                  </div>
                )
              })}
          </div>
        </div>
      ) : null}
    </div>
  )
}
