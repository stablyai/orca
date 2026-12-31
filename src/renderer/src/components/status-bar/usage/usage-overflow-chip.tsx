import React from 'react'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { UsagePercentageDisplay } from '#shared/agent-usage/display/usage-percentage-display'
import type { StatusBarUsageMode } from '#shared/status-bar/status-bar-usage-mode'
import { useTranslate } from '@/i18n/use-translate'
import { getStatusBarUsageSections } from '../composition/status-bar-usage-sections'
import { formatUsageChipTitle } from './usage-chip-title'
import { UsageReadingTooltip } from './UsageReadingTooltip'

/** Stands in for the chips a narrow bar leaves out; its tooltip names them and the popover lists them. */
export function UsageOverflowChip({
  hidden,
  waitingNames,
  providerCount,
  display,
  hostLabel,
  barMode = 'compact'
}: {
  hidden: readonly ProviderRateLimits[]
  /** Left-out agents whose machine has not answered. */
  waitingNames?: readonly string[]
  providerCount: number
  display: UsagePercentageDisplay
  hostLabel?: string
  barMode?: StatusBarUsageMode
}): React.JSX.Element {
  const t = useTranslate()
  const read = (): string => {
    const names = [
      ...hidden.map((p) =>
        formatUsageChipTitle(
          p,
          getStatusBarUsageSections(p, 'compact', t, undefined, true, barMode === 'compact'),
          display,
          t
        )
      ),
      ...(waitingNames ?? [])
    ].join(', ')
    return [
      t('auto.components.status.bar.StatusBar.hiddenUsageProviders', 'Also: {{value0}}', {
        value0: names
      }),
      hostLabel
    ]
      .filter(Boolean)
      .join('\n')
  }
  const chip = (
    <span className="inline-grid h-4 items-center justify-items-center rounded-full border border-border px-1.5 text-[11px] font-medium tabular-nums text-foreground">
      {/* Why: reserve the widest count so the measured width doesn't depend on how many are hidden. */}
      <span aria-hidden="true" className="invisible col-start-1 row-start-1">
        +{providerCount}
      </span>
      <span className="col-start-1 row-start-1">
        +{Math.max(1, hidden.length + (waitingNames?.length ?? 0))}
      </span>
    </span>
  )
  // Why: the off-layout copy that reserves this chip's width hides nothing.
  const hasHidden = hidden.length > 0 || Boolean(waitingNames?.length)
  return hasHidden ? <UsageReadingTooltip read={read}>{chip}</UsageReadingTooltip> : chip
}
