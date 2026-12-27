import React, { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { UsageWindowTrend } from '#shared/agent-usage/display/usage-trend'
import { fmtUsageAxisTime, fmtUsageTipTime, UsageChartGrid } from './UsageTrendChart'
import {
  USAGE_ACCOUNT_CHART_DOT,
  USAGE_ACCOUNT_CHART_FILL,
  usageAccountColorIndex
} from './usage-trend-series'

const VB_H = 150
const PAD_L = 28
const PAD_R = 8
const PAD_T = 10
const PAD_B = 20
const PLOT_H = VB_H - PAD_T - PAD_B

export function UsagePaceChart({
  trend,
  accountRowIds,
  highlightedAccountId = null,
  onHoverAccount,
  ariaLabel
}: {
  trend: UsageWindowTrend
  accountRowIds?: readonly string[]
  highlightedAccountId?: string | null
  onHoverAccount?: (accountId: string | null) => void
  ariaLabel: string
}): React.JSX.Element {
  const t = useTranslate()
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const resolvedRowIds = accountRowIds ?? trend.accountOrder.map((a) => a.id)
  const vbW = 400
  const plotW = vbW - PAD_L - PAD_R
  const buckets = trend.paceBuckets
  const yMax =
    Math.ceil(
      Math.max(trend.evenPacePerBucket * 1.4, ...buckets.map((b) => b.pooledBurn), 20) / 10
    ) * 10
  const yOf = (val: number): number =>
    +(PAD_T + (1 - Math.max(0, Math.min(yMax, val)) / yMax) * PLOT_H).toFixed(1)
  const slotW = plotW / Math.max(1, buckets.length)
  const barW = Math.max(10, Math.min(48, slotW * 0.56))
  const hovered = hoverIdx !== null ? (buckets[hoverIdx] ?? null) : null

  return (
    <div className="relative w-full">
      <svg
        viewBox={`0 0 ${vbW} ${VB_H}`}
        role="img"
        aria-label={ariaLabel}
        className="block h-[150px] w-full select-none overflow-visible"
        onMouseLeave={() => setHoverIdx(null)}
      >
        <UsageChartGrid ticks={[0, Math.round(yMax / 2), yMax]} yOf={yOf} vbW={vbW} />
        <line
          x1={PAD_L}
          y1={yOf(trend.evenPacePerBucket)}
          x2={vbW - PAD_R}
          y2={yOf(trend.evenPacePerBucket)}
          strokeWidth={1}
          strokeDasharray="3 3"
          className="stroke-muted-foreground/60"
        />
        {buckets.map((bucket, idx) => {
          const slotX = PAD_L + slotW * idx
          const barX = slotX + (slotW - barW) / 2
          const isHov = hoverIdx === idx
          let stackY = yOf(0)
          return (
            <g key={bucket.index} onMouseEnter={() => setHoverIdx(idx)}>
              <rect
                x={slotX}
                y={PAD_T}
                width={slotW}
                height={PLOT_H}
                className={isHov ? 'fill-foreground/5' : 'fill-transparent'}
              />
              {!bucket.recorded ? (
                <line
                  x1={barX}
                  y1={yOf(0) - 1}
                  x2={barX + barW}
                  y2={yOf(0) - 1}
                  strokeWidth={2}
                  strokeDasharray={bucket.future ? '2 2' : undefined}
                  className="stroke-border"
                />
              ) : (
                bucket.perAccount.map((seg, sIdx) => {
                  if (seg.burn <= 0) {
                    return null
                  }
                  const segH = Math.max(1.5, (seg.burn / yMax) * PLOT_H)
                  stackY -= segH
                  const dimmed = highlightedAccountId !== null && highlightedAccountId !== seg.id
                  return (
                    <rect
                      key={seg.id}
                      x={barX}
                      y={stackY}
                      width={barW}
                      height={segH}
                      rx={1.5}
                      className={
                        USAGE_ACCOUNT_CHART_FILL[
                          usageAccountColorIndex(seg.id, resolvedRowIds, sIdx)
                        ]
                      }
                      style={{ opacity: dimmed ? 0.25 : 1 }}
                      onMouseEnter={() => onHoverAccount?.(seg.id)}
                      onMouseLeave={() => onHoverAccount?.(null)}
                    />
                  )
                })
              )}
              <text
                x={slotX + slotW / 2}
                y={VB_H - 4}
                textAnchor="middle"
                fontSize={9}
                className={isHov ? 'fill-foreground font-medium' : 'fill-muted-foreground'}
              >
                {fmtUsageAxisTime(bucket.startMs, trend.windowMinutes, true)}
              </text>
            </g>
          )
        })}
      </svg>

      {hovered ? (
        <div
          className="pointer-events-none absolute top-1 z-20 min-w-[150px] rounded-md border border-border bg-popover px-2 py-1.5 text-[11px] text-popover-foreground shadow-md"
          style={hoverIdx !== null && hoverIdx >= buckets.length / 2 ? { left: 6 } : { right: 6 }}
        >
          <div className="mb-1 font-medium">
            {fmtUsageAxisTime(hovered.startMs, trend.windowMinutes, true)}
          </div>
          {hovered.future ? (
            <div className="text-muted-foreground">
              {t('auto.components.status.bar.UsageDetails.upcomingBucket', 'Upcoming')}
            </div>
          ) : !hovered.recorded ? (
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
                    ? t('auto.components.status.bar.UsageDetails.pooledBurnLabel', 'Pooled burn')
                    : t('auto.components.status.bar.UsageDetails.burnLabel', 'Burn')}
                </span>
                <span className="font-medium">{hovered.pooledBurn}%</span>
              </div>
              {trend.accountOrder.length > 1 &&
                hovered.perAccount.map((item, idx) => (
                  <div key={item.id} className="flex items-center justify-between gap-3">
                    <span className="flex min-w-0 items-center gap-1.5 truncate text-muted-foreground">
                      <span
                        className={`inline-block size-1.5 shrink-0 rounded-full ${USAGE_ACCOUNT_CHART_DOT[usageAccountColorIndex(item.id, resolvedRowIds, idx)]}`}
                      />
                      <span className="truncate">{item.label}</span>
                    </span>
                    <span>{item.burn}%</span>
                  </div>
                ))}
              <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-0.5 text-muted-foreground">
                <span>
                  {t('auto.components.status.bar.UsageDetails.evenPaceLabel', 'Even pace')}
                </span>
                <span>{trend.evenPacePerBucket}%</span>
              </div>
            </div>
          )}
        </div>
      ) : null}
    </div>
  )
}
