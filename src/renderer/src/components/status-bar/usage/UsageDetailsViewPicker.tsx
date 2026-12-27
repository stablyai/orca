import { historyForOwner, readUsageHistory, type UsageHistory } from './usage-details-history'
import React, { useEffect, useMemo, useState } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import type { UsagePercentageDisplay } from '#shared/agent-usage/display/usage-percentage-display'
import type { UsageDetailsView } from '#shared/agent-usage/display/usage-details-view'
import { buildUsageWindowTrend } from '#shared/agent-usage/display/usage-trend'
import { computeUsageNextRefill } from '#shared/agent-usage/display/usage-details-view'
import {
  LOCAL_USAGE_READINGS_HOST_ID,
  type UsageReadingsSnapshot
} from '#shared/agent-usage/rate-limits/usage-readings-types'
import { useUsageDetailsPausedAccounts } from './use-usage-details-paused-accounts'
import { PooledUsageRing } from './PooledUsageRing'
import { UsageTrendChart } from './UsageTrendChart'
import { UsagePaceChart } from './UsagePaceChart'
import type { UsageDetailsAgentSection, UsageDetailsWindowPool } from './usage-details-model'
import { RingSegmentTooltipContent, RunOutCaption } from './UsageDetailsRow'
import { buildWindowElapsedTip } from './usage-window-elapsed-tip'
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
  readingsHostId: string | null,
  pausedEnabled = true,
  /** Reads again once the machine is back. */
  unreachable = false
) {
  const [result, setResult] = useState<UsageHistory | null>(null)
  const history = readingsHostId ? historyForOwner(result, readingsHostId) : null
  const view = useAppStoreKey('usageDetailsView')
  const setView = appStoreActions.setUsageDetailsView
  const pausedAccounts = useUsageDetailsPausedAccounts(
    readingsHostId === LOCAL_USAGE_READINGS_HOST_ID ? null : readingsHostId,
    open && pausedEnabled
  )

  useEffect(() => {
    if (open) {
      appStoreActions.recordFeatureInteraction('usage-tracking')
    }
  }, [open])

  useEffect(() => {
    if (unreachable) {
      // Forget a failed read, so the machine's return waits instead of claiming there is nothing.
      setResult((shown) => (shown?.snapshot ? shown : null))
      return
    }
    if (!open || !readingsHostId) {
      return
    }
    let cancelled = false
    void readUsageHistory(readingsHostId).then((next) => {
      if (!cancelled) {
        // A failed refresh keeps the week already read from this machine.
        setResult((shown) =>
          !next.snapshot && shown?.owner === next.owner && shown.snapshot ? shown : next
        )
      }
    })
    return () => {
      cancelled = true
    }
  }, [open, readingsHostId, unreachable])

  return {
    readings: history?.snapshot ?? null,
    readingsPending: readingsHostId !== null && !history && !unreachable,
    history,
    view,
    setView,
    pausedAccounts
  }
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
  onHoverAccount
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
}): React.JSX.Element {
  const t = useTranslate()
  const [ringHoveredId, setRingHoveredId] = useState<string | null>(null)
  const [paceTickHovered, setPaceTickHovered] = useState(false)
  const multi = section.accounts.length > 1
  const partial =
    multi && !section.anyLoading && wp.pool !== null && wp.pool.count < wp.totalAccounts
  const paceTip =
    wp.pool && wp.pool.meanElapsedShare !== null ? (
      <WindowElapsedTooltipContent
        wp={wp}
        elapsedShare={wp.pool.meanElapsedShare}
        loading={section.anyLoading}
        now={now}
      />
    ) : null
  // Why: an unmounted tick never fires mouseleave, so drop the hover when it disappears.
  if (paceTickHovered && (paceTip === null || view !== 'ring')) {
    setPaceTickHovered(false)
  }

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
  const ringTooltipNode = paceTickHovered ? (
    paceTip
  ) : hoveredRingAccount ? (
    <RingSegmentTooltipContent
      account={hoveredRingAccount}
      windowKey={wp.key}
      dotClass={hoveredRingDotClass}
      display={display}
      now={now}
    />
  ) : wp.pool === null ? (
    section.anyLoading ? (
      t('auto.components.status.bar.UsageDetails.readingUsage', 'Reading usage…')
    ) : (
      t('auto.components.status.bar.UsageRosterPanel.usageUnavailable', 'Usage unavailable')
    )
  ) : null
  const ringSvg = (
    <PooledUsageRing
      pool={wp.pool}
      display={display}
      size={140}
      pulse={section.anyLoading && !wp.pool}
      accountRowIds={accountRowIds}
      accountLabelsById={accountLabelsById}
      highlightedAccountId={highlightedAccountId}
      onHoverAccount={wp.pool && wp.pool.segments.length > 0 ? handleRingHover : undefined}
      onHoverPaceTick={setPaceTickHovered}
      centerCaption={
        display === 'remaining'
          ? t('auto.components.status.bar.UsageDetails.leftSuffix', 'left')
          : t('auto.components.status.bar.UsageDetails.usedSuffix', 'used')
      }
      ariaLabel={`${section.name} ${wp.label}`}
    />
  )

  return (
    <div data-usage-window-cell={wp.key} className="w-full text-xs">
      <div className="h-4 text-center text-2xs text-muted-foreground">
        {partial && wp.pool
          ? t('auto.components.status.bar.UsageDetails.partialAccounts', '{{count}} of {{total}}', {
              count: wp.pool.count,
              total: wp.totalAccounts
            })
          : null}
      </div>
      <div
        data-usage-chart-slot={wp.key}
        className="flex h-[150px] w-full items-center justify-center"
      >
        {view === 'ring' ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <div className="cursor-default" onMouseLeave={() => setPaceTickHovered(false)}>
                {ringSvg}
              </div>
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
            accountRowIds={accountRowIds}
            pausedAccountIds={pausedAccountIds}
            highlightedAccountId={highlightedAccountId}
            onHoverAccount={onHoverAccount}
            ariaLabel={`${section.name} ${wp.label}`}
          />
        ) : (
          <UsagePaceChart
            trend={trend}
            accountRowIds={accountRowIds}
            highlightedAccountId={highlightedAccountId}
            onHoverAccount={onHoverAccount}
            ariaLabel={`${section.name} ${wp.label}`}
          />
        )}
      </div>
      <UsageDetailsCaption loading={section.anyLoading && wp.pool !== null}>
        <RunOutCaption wp={wp} reading={section.anyLoading} now={now} />
        {nextRefill && wp.estimate.kind !== 'limit' ? (
          <span className="text-2xs tabular-nums text-muted-foreground">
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
      </UsageDetailsCaption>
    </div>
  )
}

export function UsageDetailsCaption({
  loading,
  children
}: {
  loading: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="mt-1.5 flex h-9 flex-col items-center justify-center gap-0.5 text-center text-xs text-muted-foreground">
      {loading ? (
        <div
          aria-hidden
          className="flex animate-pulse flex-col items-center gap-1.5 motion-reduce:animate-none"
        >
          <span className="h-2.5 w-28 rounded bg-foreground/10" />
          <span className="h-2 w-36 rounded bg-foreground/10" />
        </div>
      ) : (
        children
      )}
    </div>
  )
}

// Why: one place for the ring tick wording so it is easy to revise.
function WindowElapsedTooltipContent({
  wp,
  elapsedShare,
  loading,
  now
}: {
  wp: UsageDetailsWindowPool
  elapsedShare: number
  loading: boolean
  now: number
}): React.JSX.Element | null {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const tip = buildWindowElapsedTip({ wp, elapsedShare, loading, now, intlLocale, t })
  if (!tip) {
    return null
  }
  return (
    <div className="space-y-0.5 whitespace-nowrap">
      {tip.verdict ? <div className="font-medium">{tip.verdict}</div> : null}
      <div>{tip.facts}</div>
      {tip.outcome ? <div>{tip.outcome}</div> : null}
    </div>
  )
}
