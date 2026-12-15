import React, { useId, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import {
  usageEvenPaceAt,
  type UsageTrendSample,
  type UsageWindowTrend
} from '../../../../../shared/agent-usage/display/usage-trend'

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
const AXIS_FONT = 9
const AXIS_LABEL_GAP = 4

// Why: SVG text width is unknown before paint; ~0.6em per glyph (1em for wide CJK) is enough to detect collisions.
function axisLabelWidth(label: string): number {
  let ems = 0
  for (const ch of label) {
    ems += (ch.codePointAt(0) ?? 0) >= 0x2e80 ? 1 : 0.6
  }
  return ems * AXIS_FONT
}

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
  const vbW = wide ? 540 : 280
  const plotW = vbW - PAD_L - PAD_R
  const spanMs = Math.max(1, trend.endMs - trend.startMs)
  const xOf = (tMs: number): number =>
    +(PAD_L + Math.max(0, Math.min(1, (tMs - trend.startMs) / spanMs)) * plotW).toFixed(1)
  const yOf = (pct: number): number =>
    +(PAD_T + (1 - Math.max(0, Math.min(100, pct)) / 100) * PLOT_H).toFixed(1)

  const allPoints: UsageTrendSample[] = [
    ...(trend.dottedOrigin ? [trend.dottedOrigin] : []),
    ...trend.samples,
    ...trend.projection
  ]
  const pathOf = (pts: readonly UsageTrendSample[]): string =>
    pts.map((s, i) => `${i === 0 ? 'M' : 'L'}${xOf(s.tMs)} ${yOf(s.pooled)}`).join(' ')
  const solidPath = pathOf(trend.samples)
  const firstSolid = trend.samples[0]
  const lastSolid = trend.samples.at(-1)
  const areaPath =
    trend.samples.length > 1 && lastSolid
      ? `${solidPath} L${xOf(lastSolid.tMs)} ${yOf(0)} L${xOf(firstSolid.tMs)} ${yOf(0)} Z`
      : ''
  const dottedPath =
    trend.dottedOrigin && firstSolid ? pathOf([trend.dottedOrigin, firstSolid]) : ''
  const projPath =
    lastSolid && trend.projection.length > 0 ? pathOf([lastSolid, ...trend.projection]) : ''
  const nowX = xOf(trend.nowMs)
  const windowMs = trend.windowMinutes * 60_000
  const paceKneeMs = Math.max(trend.startMs, Math.min(trend.endMs, trend.evenPaceStartMs))
  const pacePath = [trend.startMs, paceKneeMs, trend.endMs]
    .map(
      (tMs, i) =>
        `${i === 0 ? 'M' : 'L'}${xOf(tMs)} ${yOf(usageEvenPaceAt(tMs, trend.evenPaceStartMs, windowMs, display))}`
    )
    .join(' ')
  const startLabel = fmtUsageAxisTime(trend.startMs, trend.windowMinutes)
  const endLabel = fmtUsageAxisTime(trend.endMs, trend.windowMinutes)
  const nowLabel = t('auto.components.status.bar.UsageDetails.axisNow', 'Now')
  const nowHalfW = axisLabelWidth(nowLabel) / 2
  // Why: "Now" wins when it would collide with a window-edge label.
  const showStartLabel = nowX - nowHalfW >= PAD_L + axisLabelWidth(startLabel) + AXIS_LABEL_GAP
  const showEndLabel = nowX + nowHalfW <= vbW - PAD_R - axisLabelWidth(endLabel) - AXIS_LABEL_GAP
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
        {dottedPath ? (
          <path
            d={dottedPath}
            fill="none"
            strokeWidth={1.75}
            strokeDasharray="2 3"
            className="stroke-chart-2/70"
          />
        ) : null}
        {trend.accountOrder.length > 1 && highlightedAccountId !== null && trend.samples.length > 1
          ? trend.accountOrder.map((acct, idx) => {
              if (acct.id !== highlightedAccountId) {
                return null
              }
              const d = trend.samples
                .map(
                  (s, i) =>
                    `${i === 0 ? 'M' : 'L'}${xOf(s.tMs)} ${yOf(s.perAccount.find((a) => a.id === acct.id)?.value ?? s.pooled)}`
                )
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
        {projPath ? (
          <path
            d={projPath}
            fill="none"
            strokeWidth={1.5}
            strokeDasharray="4 3"
            className="stroke-chart-2/70"
          />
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
              className="fill-chart-2 stroke-popover"
            />
          </>
        ) : null}
        {showStartLabel ? (
          <text
            x={PAD_L}
            y={VB_H - 4}
            textAnchor="start"
            fontSize={AXIS_FONT}
            className="fill-muted-foreground"
          >
            {startLabel}
          </text>
        ) : null}
        <text
          x={nowX}
          y={VB_H - 4}
          textAnchor="middle"
          fontSize={AXIS_FONT}
          className="fill-foreground"
        >
          {nowLabel}
        </text>
        {showEndLabel ? (
          <text
            x={vbW - PAD_R}
            y={VB_H - 4}
            textAnchor="end"
            fontSize={AXIS_FONT}
            className="fill-muted-foreground"
          >
            {endLabel}
          </text>
        ) : null}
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
          {!hovered.recorded && !hovered.projected ? (
            <div className="text-muted-foreground">
              {trend.recordedSinceMs
                ? t(
                    'auto.components.status.bar.UsageDetails.notRecordedSince',
                    'Not recorded · recording since {{time}}',
                    { time: fmtUsageTipTime(trend.recordedSinceMs, trend.windowMinutes) }
                  )
                : t('auto.components.status.bar.UsageDetails.notRecorded', 'Not recorded')}
            </div>
          ) : (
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
              {trend.accountOrder.length > 1 &&
                hovered.perAccount.map((item, idx) => (
                  <div key={item.id} className="flex items-center justify-between gap-3">
                    <span className="flex min-w-0 items-center gap-1.5 truncate text-muted-foreground">
                      <span
                        className={`inline-block size-1.5 shrink-0 rounded-full ${SERIES_DOT[idx % SERIES_DOT.length]}`}
                      />
                      <span className="truncate">{item.label}</span>
                    </span>
                    <span>{item.value}%</span>
                  </div>
                ))}
              <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-0.5 text-muted-foreground">
                <span>
                  {t('auto.components.status.bar.UsageDetails.evenPaceLabel', 'Even pace')}
                </span>
                <span>
                  {hovered.evenPace}% {unit}
                </span>
              </div>
            </div>
          )}
        </div>
      ) : null}
    </div>
  )
}
