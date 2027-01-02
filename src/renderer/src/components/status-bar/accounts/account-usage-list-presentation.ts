import type { Translate } from '@/i18n/use-translate'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { selectAntigravitySummaryBuckets } from '#shared/agent-usage/rate-limits/antigravity-usage-buckets'
import { getBlockedUsageWindows } from '#shared/agent-usage/rate-limits/rate-limit-spent-windows'
import type { UsagePercentageDisplay } from '#shared/agent-usage/display/usage-percentage-display'
import {
  createPoolGroupLabelIndex,
  isGroupedUsagePool,
  type PoolGroupLabelIndex
} from '#shared/agent-usage/display/grouped-usage-pool'
import { formatBareUsagePercentage } from '../usage/usage-percentage-label'
import { isUsageDimmed } from '../usage/usage-health-tone'
import { formatPoolRosterLabel } from '../usage/usage-pool-label'
import { getWindowSections } from '../usage/provider-usage-labels'

export type AccountUsageRowLayout = 'default' | 'multi-account' | 'single-account'

type AccountUsageListLayoutInput = {
  rowCount: number
  singleActiveRow: boolean
  hasRowBadgeOrAction?: boolean
}

type AccountUsageListLayout = {
  hideInlineAccountLabel: boolean
  rowLayout: Exclude<AccountUsageRowLayout, 'default'>
}

type AccountUsageDisplayRow = {
  key: string
  label: string
  name: string
  window: RateLimitWindow
  usedPercent: number
  percentageText: string
  blocker: RateLimitWindow | undefined
  resetAt: number | null
  dimmed: boolean
}

export function formatAccountHoverTitle(label: string, detail?: string | null): string {
  return detail ? `${label}\n${detail}` : label
}

/** Omit the redundant inline account label for a single active account without badges/actions. */
export function getAccountUsageListLayout({
  rowCount,
  singleActiveRow,
  hasRowBadgeOrAction = false
}: AccountUsageListLayoutInput): AccountUsageListLayout {
  const hideInlineAccountLabel = rowCount === 1 && singleActiveRow && !hasRowBadgeOrAction
  return {
    hideInlineAccountLabel,
    rowLayout: hideInlineAccountLabel ? 'single-account' : 'multi-account'
  }
}

export function buildAccountUsageDisplay({
  limits,
  display,
  fullWhenSpent,
  t,
  sourceBuckets
}: {
  limits: ProviderRateLimits
  display: UsagePercentageDisplay
  fullWhenSpent: boolean
  t: Translate
  sourceBuckets?: ProviderRateLimits['buckets']
}): {
  rows: AccountUsageDisplayRow[]
  pools: PoolGroupLabelIndex
} {
  const sections = getWindowSections(
    limits.provider === 'antigravity' && limits.buckets
      ? { ...limits, buckets: [...selectAntigravitySummaryBuckets(limits.buckets)] }
      : limits,
    t
  )
  const pools = createPoolGroupLabelIndex(sourceBuckets ?? limits.buckets ?? [])
  const blocked = getBlockedUsageWindows(limits)
  const rows: AccountUsageDisplayRow[] = []

  for (const { window, label } of sections) {
    if (!window) {
      continue
    }
    const blocker = blocked.get(window)
    rows.push({
      key: label,
      label,
      name: isGroupedUsagePool(window) ? formatPoolRosterLabel(window, pools, t) : label,
      window,
      usedPercent: window.usedPercent,
      percentageText: formatBareUsagePercentage(window.usedPercent, display, t),
      blocker,
      resetAt: blocker ? blocker.resetsAt : window.resetsAt,
      dimmed: isUsageDimmed(window.usedPercent, Boolean(blocker), fullWhenSpent)
    })
  }

  return { rows, pools }
}
