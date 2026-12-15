import React, { useEffect, useMemo, useState } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '../../../store/index'
import { appStoreActions } from '@/store/actions'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import type { UsageDetailsView } from '../../../../../shared/agent-usage/display/usage-details-view'
import { buildUsageWindowTrend } from '../../../../../shared/agent-usage/display/usage-trend'
import { computeUsageNextRefill } from '../../../../../shared/agent-usage/display/usage-details-view'
import {
  LOCAL_USAGE_READINGS_HOST_ID,
  type UsageReadingsSnapshot
} from '../../../../../shared/agent-usage/rate-limits/usage-readings-types'
import { useUsageDetailsPausedAccounts } from './use-usage-details-paused-accounts'
import { PooledUsageRing } from './PooledUsageRing'
import { UsageTrendChart } from './UsageTrendChart'
import { UsagePaceChart } from './UsagePaceChart'
import type { UsageDetailsAgentSection, UsageDetailsWindowPool } from './usage-details-model'
import { RingSegmentTooltipContent, RunOutCaption } from './UsageDetailsRow'
import {
  buildAccountColorOrder,
  USAGE_ACCOUNT_CHART_DOT,
  usageAccountColorIndex
} from './usage-trend-series'

export function formatRefillDuration(ms: number): string {
  const mins = Math.max(1, Math.round(ms / 60_000))
  const days = Math.floor(mins / 1440)
  const hours = Math.floor((mins % 1440) / 60)
  const rem = mins % 60
  if (days > 0) {
    return hours > 0 ? `${days}d ${hours}h` : `${days}d`
  }
  if (hours > 0) {
    return rem > 0 ? `${hours}h ${rem}m` : `${hours}h`
  }
  return `${rem}m`
}

export function useUsageDetailsChartState(
  open: boolean,
  readingsHostId: string,
  pausedEnabled = true
) {
  const [readings, setReadings] = useState<UsageReadingsSnapshot | null>(null)
  const legacyGlobalView = useAppStore((s) => s.usageDetailsView)
  const viewByAgent = useAppStore((s) => s.usageDetailsViewByAgent)
  const setViewForAgent = appStoreActions.setUsageDetailsViewForAgent
  const pausedAccounts = useUsageDetailsPausedAccounts(
    readingsHostId === LOCAL_USAGE_READINGS_HOST_ID ? null : readingsHostId,
    open && pausedEnabled
  )

  useEffect(() => {
    if (!open) {
      return
    }
    let cancelled = false
    void window.api.rateLimits
      .getReadings?.(readingsHostId)
      .then((snapshot) => {
        if (!cancelled) {
          setReadings(snapshot)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [open, readingsHostId])

  return { readings, legacyGlobalView, viewByAgent, setViewForAgent, pausedAccounts }
}

export function UsageDetailsWindowCell({
  section,
  wp,
  display,
  view,
  readings,
  readingsHostId,
  now,
  highlightedAccountId,
  onHoverAccount,
  singleChart = true,
  hideWindowLabel = false
}: {
  section: UsageDetailsAgentSection
  wp: UsageDetailsWindowPool
  display: UsagePercentageDisplay
  view: UsageDetailsView
  readings: UsageReadingsSnapshot | null
  readingsHostId: string
  now: number
  highlightedAccountId: string | null
  onHoverAccount?: (accountId: string | null) => void
  singleChart?: boolean
  hideWindowLabel?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [ringHoveredId, setRingHoveredId] = useState<string | null>(null)
  const multi = section.accounts.length > 1
  const partial =
    multi && !section.anyLoading && wp.pool !== null && wp.pool.count < wp.totalAccounts
  const pacePct =
    wp.pool && wp.pool.meanElapsedShare !== null
      ? Math.round(
          (display === 'remaining' ? 1 - wp.pool.meanElapsedShare : wp.pool.meanElapsedShare) * 100
        )
      : null
  const ringTip =
    wp.pool === null
      ? t('auto.components.status.bar.UsageDetails.noReading', 'No reading')
      : pacePct === null
        ? null
        : display === 'remaining'
          ? t(
              'auto.components.status.bar.UsageDetails.evenPaceLeft',
              'Even pace: {{percent}}% left by now',
              { percent: pacePct }
            )
          : t(
              'auto.components.status.bar.UsageDetails.evenPaceUsed',
              'Even pace: {{percent}}% used by now',
              { percent: pacePct }
            )

  const isSingleWindow = singleChart
  const trendAccounts = useMemo(
    () =>
      section.accounts.map((a) => {
        const m = a.windows.find((w) => w.key === wp.key)
        return {
          id: a.id,
          readingsAccountId: a.readingsAccountId,
          label: a.label,
          usedPercent: m ? m.usedPercent : null,
          resetsAt: m ? m.resetsAt : null,
          updatedAt: a.updatedAt,
          stale: a.stale
        }
      }),
    [section.accounts, wp.key]
  )
  // Ring only needs the next refill; hover re-renders must not rebuild chart history.
  const trend = useMemo(
    () =>
      view === 'ring'
        ? null
        : buildUsageWindowTrend({
            hostId: readingsHostId,
            provider: section.provider,
            readingWindowKey: wp.readingWindowKey,
            windowMinutes: wp.windowMinutes,
            display,
            nowMs: now,
            accounts: trendAccounts,
            readings
          }),
    [view, readingsHostId, section.provider, wp, display, now, trendAccounts, readings]
  )
  const nextRefill = trend
    ? trend.nextRefill
    : computeUsageNextRefill(
        trendAccounts.filter((a) => a.usedPercent !== null),
        now
      )

  const accountRowIds = buildAccountColorOrder(section.accounts)
  const pausedAccountIds = useMemo(() => {
    const ids = section.accounts.filter((a) => a.paused).map((a) => a.id)
    return ids.length > 0 ? new Set(ids) : undefined
  }, [section.accounts])
  const accountLabelsById = new Map(section.accounts.map((a) => [a.id, a.label]))
  const handleRingHover = (accountId: string | null): void => {
    setRingHoveredId(accountId)
    onHoverAccount?.(accountId)
  }
  const hoveredRingAccount =
    ringHoveredId !== null ? (section.accounts.find((a) => a.id === ringHoveredId) ?? null) : null
  const hoveredRingDotClass =
    hoveredRingAccount && multi
      ? USAGE_ACCOUNT_CHART_DOT[usageAccountColorIndex(hoveredRingAccount.id, accountRowIds, 0)]
      : null
  const ringTooltipNode = hoveredRingAccount ? (
    <RingSegmentTooltipContent
      account={hoveredRingAccount}
      windowKey={wp.key}
      dotClass={hoveredRingDotClass}
      display={display}
      now={now}
    />
  ) : (
    ringTip
  )
  const ringSvg = (
    <PooledUsageRing
      pool={wp.pool}
      display={display}
      size={120}
      pulse={section.anyLoading && !wp.pool}
      accountRowIds={accountRowIds}
      accountLabelsById={accountLabelsById}
      highlightedAccountId={highlightedAccountId}
      onHoverAccount={wp.pool && wp.pool.segments.length > 0 ? handleRingHover : undefined}
      ariaLabel={`${section.name} ${wp.label}`}
    />
  )

  return (
    <div
      data-usage-window-cell={wp.key}
      className={cn(
        'flex flex-col items-center gap-1.5 text-xs',
        isSingleWindow ? 'w-full' : 'min-w-[196px] flex-1 basis-[196px]'
      )}
    >
      {!hideWindowLabel ? (
        <span className="whitespace-nowrap font-medium text-foreground">
          {view === 'trend' && isSingleWindow
            ? t('auto.components.status.bar.UsageDetails.lastSevenDays', 'Last 7 days')
            : wp.label}
          {partial && wp.pool ? (
            <span className="font-normal text-muted-foreground">
              {' · '}
              {t(
                'auto.components.status.bar.UsageDetails.partialAccounts',
                '{{count}} of {{total}}',
                { count: wp.pool.count, total: wp.totalAccounts }
              )}
            </span>
          ) : null}
        </span>
      ) : partial && wp.pool ? (
        <span className="whitespace-nowrap text-[11px] font-normal text-muted-foreground">
          {t('auto.components.status.bar.UsageDetails.partialAccounts', '{{count}} of {{total}}', {
            count: wp.pool.count,
            total: wp.totalAccounts
          })}
        </span>
      ) : null}
      <div
        data-usage-chart-slot={wp.key}
        className="flex h-[120px] w-full items-center justify-center"
      >
        {view === 'ring' ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <div className="cursor-default">{ringSvg}</div>
            </TooltipTrigger>
            {ringTooltipNode !== null ? (
              <TooltipContent side="right" sideOffset={8}>
                {ringTooltipNode}
              </TooltipContent>
            ) : null}
          </Tooltip>
        ) : !trend ? null : view === 'trend' ? (
          <UsageTrendChart
            trend={trend}
            display={display}
            wide={isSingleWindow}
            accountRowIds={accountRowIds}
            pausedAccountIds={pausedAccountIds}
            highlightedAccountId={highlightedAccountId}
            ariaLabel={`${section.name} ${wp.label}`}
          />
        ) : (
          <UsagePaceChart
            trend={trend}
            wide={isSingleWindow}
            accountRowIds={accountRowIds}
            highlightedAccountId={highlightedAccountId}
            ariaLabel={`${section.name} ${wp.label}`}
          />
        )}
      </div>
      <div className="flex flex-col items-center gap-0.5 text-center">
        <RunOutCaption wp={wp} anyLoading={section.anyLoading} now={now} />
        {nextRefill ? (
          <span className="text-[11px] tabular-nums text-muted-foreground">
            {t(
              'auto.components.status.bar.UsageDetails.nextRefill',
              'Next reset in {{time}} · +{{percent}}% back',
              {
                percent: nextRefill.gainPercent,
                time: formatRefillDuration(nextRefill.inMs)
              }
            )}
          </span>
        ) : null}
      </div>
    </div>
  )
}
