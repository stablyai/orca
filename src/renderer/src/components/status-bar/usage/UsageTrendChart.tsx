import React, { useId, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import {
  usageEvenPaceAt,
  type UsageTrendSample,
  type UsageWindowTrend
} from '../../../../../shared/agent-usage/display/usage-trend'
import {
  buildUsageTrendAccountLines,
  USAGE_ACCOUNT_CHART_DOT,
  USAGE_ACCOUNT_CHART_FILL,
  USAGE_ACCOUNT_CHART_STROKE,
  usageAccountColorIndex,
  type UsageTrendPoint
} from './usage-trend-series'
import { UsageTrendAxisLabels } from './UsageTrendAxisLabels'

const VB_H = 120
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
  wide = false,
  pulse = false,
  ariaLabel
}: {
  wide?: boolean
  pulse?: boolean
  ariaLabel: string
}): React.JSX.Element {
  const vbW = wide ? 430 : 220
  const yOf = (pct: number): number => PAD_T + (1 - pct / 100) * PLOT_H
  return (
    <svg
      viewBox={`0 0 ${vbW} ${VB_H}`}
      role="img"
      aria-label={ariaLabel}
      className={cn(
        'block h-[120px] w-full select-none overflow-visible',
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
  wide = false,
  accountRowIds,
  highlightedAccountId = null,
  ariaLabel
}: {
  trend: UsageWindowTrend
  display: UsagePercentageDisplay
  wide?: boolean
  accountRowIds?: readonly string[]
  highlightedAccountId?: string | null
  ariaLabel: string
}): React.JSX.Element {
  const t = useTranslate()
  const gradId = useId()
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const vbW = wide ? 430 : 220
  const plotW = vbW - PAD_L - PAD_R
  const spanMs = Math.max(1, trend.endMs - trend.startMs)
  const xOf = (tMs: number): number =>
    +(PAD_L + Math.max(0, Math.min(1, (tMs - trend.startMs) / spanMs)) * plotW).toFixed(1)
  const yOf = (pct: number): number =>
    +(PAD_T + (1 - Math.max(0, Math.min(100, pct)) / 100) * PLOT_H).toFixed(1)

  const allPoints: UsageTrendSample[] = [...trend.samples, ...trend.projection]
  const pathOf = (pts: readonly UsageTrendSample[]): string =>
    pts.map((s, i) => `${i === 0 ? 'M' : 'L'}${xOf(s.tMs)} ${yOf(s.pooled)}`).join(' ')
  const pointsPath = (pts: readonly UsageTrendPoint[]): string =>
    pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${xOf(p.tMs)} ${yOf(p.value)}`).join(' ')
  const resolvedRowIds = accountRowIds ?? trend.accountOrder.map((a) => a.id)
  const accountLines = buildUsageTrendAccountLines(trend, resolvedRowIds)
  const highlightedLine = accountLines.find((line) => line.id === highlightedAccountId) ?? null
  const hasHighlight = highlightedLine !== null
  const isSingle = accountLines.length === 0
  const mainStrokeClass = isSingle ? USAGE_ACCOUNT_CHART_STROKE[0] : 'stroke-foreground'
  const mainFillClass = isSingle ? USAGE_ACCOUNT_CHART_FILL[0] : 'fill-foreground'
  const solidPath = pathOf(trend.samples)
  const firstSolid = trend.samples[0]
  const lastSolid = trend.samples.at(-1)
  const areaPath =
    trend.samples.length > 1 && lastSolid
      ? `${solidPath} L${xOf(lastSolid.tMs)} ${yOf(0)} L${xOf(firstSolid.tMs)} ${yOf(0)} Z`
      : ''
  const nowX = xOf(trend.nowMs)
  const recordStartX = firstSolid ? xOf(firstSolid.tMs) : nowX
  const showRecordingSince = trend.isDayOne && firstSolid !== undefined && recordStartX > PAD_L + 6
  const projPath =
    lastSolid && trend.projection.length > 0 ? pathOf([lastSolid, ...trend.projection]) : ''
  const windowMs = trend.windowMinutes * 60_000
  const clampToWindow = (tMs: number): number => Math.max(trend.startMs, Math.min(trend.endMs, tMs))
  const pacePath = [
    trend.startMs,
    clampToWindow(trend.evenPaceStartMs),
    clampToWindow(trend.evenPaceStartMs + windowMs),
    trend.endMs
  ]
    .map(
      (tMs, i) =>
        `${i === 0 ? 'M' : 'L'}${xOf(tMs)} ${yOf(usageEvenPaceAt(tMs, trend.evenPaceStartMs, windowMs, display))}`
    )
    .join(' ')
  const hovered = hoverIdx !== null ? (allPoints[hoverIdx] ?? null) : null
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
        className="block h-[120px] w-full select-none overflow-visible"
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
        <path
          d={pacePath}
          fill="none"
          strokeWidth={1}
          strokeDasharray="3 3"
          className="stroke-muted-foreground/50"
        />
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
          const opacity = hasHighlight ? 0.2 : 1
          return (
            <g key={line.id} data-usage-trend-account={line.id}>
              {line.solidPoints.length > 1 ? (
                <path
                  d={pointsPath(line.solidPoints)}
                  fill="none"
                  strokeWidth={1.25}
                  className={line.strokeClass}
                  style={{ opacity }}
                />
              ) : line.solidPoints.length === 1 ? (
                <circle
                  cx={xOf(line.solidPoints[0].tMs)}
                  cy={yOf(line.solidPoints[0].value)}
                  r={2}
                  className={USAGE_ACCOUNT_CHART_FILL[line.colorIndex]}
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
            style={{ opacity: hasHighlight ? 0.45 : 1 }}
          />
        ) : null}
        {projPath ? (
          <path
            d={projPath}
            fill="none"
            strokeWidth={1.75}
            strokeDasharray="4 3"
            className={mainStrokeClass}
            style={{ opacity: hasHighlight ? 0.4 : 0.85 }}
          />
        ) : null}
        {highlightedLine ? (
          <g data-usage-trend-account={highlightedLine.id} data-usage-trend-highlighted="true">
            {highlightedLine.solidPoints.length > 1 ? (
              <path
                d={pointsPath(highlightedLine.solidPoints)}
                fill="none"
                strokeWidth={2.25}
                className={highlightedLine.strokeClass}
              />
            ) : highlightedLine.solidPoints.length === 1 ? (
              <circle
                cx={xOf(highlightedLine.solidPoints[0].tMs)}
                cy={yOf(highlightedLine.solidPoints[0].value)}
                r={2.5}
                className={USAGE_ACCOUNT_CHART_FILL[highlightedLine.colorIndex]}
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
            style={{ opacity: hasHighlight ? 0.45 : 1 }}
          />
        ) : null}
        {trend.runOutAtMs !== null ? (
          <circle
            cx={xOf(trend.runOutAtMs)}
            cy={yOf(display === 'remaining' ? 0 : 100)}
            r={3}
            strokeWidth={1.5}
            className="fill-status-warning stroke-popover"
          />
        ) : null}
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
            <circle
              cx={hoveredX}
              cy={yOf(hovered.pooled)}
              r={3.5}
              strokeWidth={1.5}
              className={`${mainFillClass} stroke-popover`}
            />
          </>
        ) : null}
        <UsageTrendAxisLabels
          startLabel={fmtUsageAxisTime(trend.startMs, trend.windowMinutes)}
          nowLabel={t('auto.components.status.bar.UsageDetails.axisNow', 'Now')}
          endLabel={fmtUsageAxisTime(trend.endMs, trend.windowMinutes)}
          left={PAD_L}
          nowX={nowX}
          right={vbW - PAD_R}
          y={VB_H - 4}
        />
      </svg>

      {hovered ? (
        <div
          className="pointer-events-none absolute top-1 z-20 min-w-[150px] rounded-md border border-border bg-popover px-2 py-1.5 text-[11px] text-popover-foreground shadow-md"
          style={hoveredX !== null && hoveredX > vbW * 0.55 ? { left: 6 } : { right: 6 }}
        >
          <div className="mb-1 flex items-center justify-between gap-2 font-medium">
            <span>{fmtUsageTipTime(hovered.tMs, trend.windowMinutes)}</span>
            {hovered.projected ? (
              <span className="text-[10px] font-normal text-muted-foreground">
                {t('auto.components.status.bar.UsageDetails.projected', 'Projected')}
              </span>
            ) : null}
          </div>
          <div className="space-y-0.5 tabular-nums">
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
            {accountLines.length > 0 &&
              hovered.perAccount.map((item, idx) => {
                const dotClass =
                  USAGE_ACCOUNT_CHART_DOT[usageAccountColorIndex(item.id, resolvedRowIds, idx)]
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
            <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-0.5 text-muted-foreground">
              <span>{t('auto.components.status.bar.UsageDetails.evenPaceLabel', 'Even pace')}</span>
              <span>
                {hovered.evenPace}% {unit}
              </span>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
