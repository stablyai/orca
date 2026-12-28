import React from 'react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { formatBalanceOnlyLabel } from './format-compact-extra-usage'
import {
  formatHeadlineWindowLabel,
  shortUsageLabel,
  getTopScopedSection,
  getUrgentScopedSection,
  getUsageHeadlineSection,
  type UsageSection
} from './usage-headline-sections'
import {
  formatLocalizedResetDuration,
  formatResetsInCaption,
  validResetAt
} from './usage-reset-caption'
import { isSpendWithoutLimit } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { getBlockedUsageWindows } from '../../../../../shared/agent-usage/rate-limits/rate-limit-spent-windows'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getStatusBarUsageWindowPreference } from '../../../../../shared/status-bar/status-bar-usage-window-preference'
import { getPinnedUsageSection } from '../composition/status-bar-usage-sections'
import { formatBareUsagePercentage, formatScopedUsageTitle } from './usage-percentage-label'
import { getUsageHealthTone } from './usage-health-tone'
import { UsageBar, UsageValue } from './usage-meter'
import { formatWindowLabel } from './rate-limit-window-localized-label'
import { formatSummaryPoolGroupLabel } from './usage-pool-label'

function ScopedUsageFlag({
  p,
  section,
  display,
  className
}: {
  p: ProviderRateLimits
  section: UsageSection
  display: UsagePercentageDisplay
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const label = formatSummaryPoolGroupLabel(p, section.window) ?? section.label
  return (
    <span
      data-usage-scoped-urgent
      title={formatScopedUsageTitle(p, section, display, t)}
      className={
        className
          ? `shrink-0 text-2xs tabular-nums text-muted-foreground ${className}`
          : 'shrink-0 text-2xs tabular-nums text-muted-foreground'
      }
    >
      {`${label} ${formatBareUsagePercentage(section.window.usedPercent, display, t)}`}
    </span>
  )
}

export function UsageRosterRowSummary({
  p,
  display,
  now
}: {
  p: ProviderRateLimits
  display: UsagePercentageDisplay
  now: number
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const windowPreference = useAppStoreKey('statusBarUsageWindowOverrides', (overrides) =>
    getStatusBarUsageWindowPreference(overrides, p.provider)
  )
  const pinned = getPinnedUsageSection(p, windowPreference, t)
  const headline = pinned
    ? {
        window: pinned.window,
        label: pinned.label || shortUsageLabel(p, pinned, false, t)
      }
    : getUsageHeadlineSection(p, t)
  const showSpend = isSpendWithoutLimit(p.extraUsage)
  if (!headline && (p.prepaidBalance || showSpend)) {
    const scoped = showSpend ? getTopScopedSection(p, t) : null
    return (
      <span className="ml-auto flex shrink-0 items-center gap-2">
        {scoped ? <ScopedUsageFlag p={p} section={scoped} display={display} /> : null}
        <span
          data-usage-balance
          className="text-right text-[12px] font-medium tabular-nums text-foreground"
        >
          {formatBalanceOnlyLabel(p, t)}
        </span>
      </span>
    )
  }
  if (!headline) {
    // Why: a Fable/MCP-only reading is still a reading; show it where the value goes, at any level.
    const only = getTopScopedSection(p, t)
    return (
      <span className="ml-auto flex shrink-0 items-center gap-2">
        {only ? (
          <span
            data-usage-scoped-only
            title={formatScopedUsageTitle(p, only, display, t)}
            className="text-right text-[12px] font-medium tabular-nums"
          >
            <span className="text-[11px] font-normal text-muted-foreground">{only.label}</span>{' '}
            {formatBareUsagePercentage(only.window.usedPercent, display, t)}
          </span>
        ) : (
          <span data-usage-not-checked className="text-[11px] text-muted-foreground">
            {t('auto.components.status.bar.UsageRosterPanel.notChecked', 'No reading yet')}
          </span>
        )}
      </span>
    )
  }
  const poolLabel = formatSummaryPoolGroupLabel(p, headline.window)
  const windowLabel = pinned
    ? (formatHeadlineWindowLabel(p, headline.window, t) ?? (headline.label || null))
    : formatHeadlineWindowLabel(p, headline.window, t)
  const headlineUrgent = getUsageHealthTone(headline.window.usedPercent) === 'urgent'
  // Show Antigravity's secondary pool whenever either pool is urgent; other providers keep reset when primary is urgent.
  const scoped = pinned
    ? null
    : headlineUrgent
      ? p.provider === 'antigravity'
        ? getTopScopedSection(p, t)
        : null
      : getUrgentScopedSection(p, t)
  // Why: a window blocked by a spent one frees nothing at its own reset; name the blocker's.
  const blocker = getBlockedUsageWindows(p).get(headline.window)
  const resetsAt = validResetAt((blocker ?? headline.window).resetsAt)
  // Why the period: "now" beside an assumed 0% would read as a reset still to come.
  const period = headline.window.windowMinutes
  const resetLabel =
    resetsAt === null
      ? null
      : (formatLocalizedResetDuration(resetsAt, now, intlLocale) ??
        (period > 0 && !windowLabel ? formatWindowLabel(period) : null))
  return (
    <span className="ml-auto flex items-center justify-end gap-2">
      {/* Why wrap and clip: without room, the window name drops to a hidden second line. */}
      <span className="-mr-2 flex h-[1lh] min-w-min flex-wrap content-start justify-end overflow-hidden text-2xs">
        <span className="flex shrink-0 items-center *:mr-2">
          {scoped ? (
            <ScopedUsageFlag
              p={p}
              section={scoped}
              display={display}
              className={poolLabel ? '@max-[380px]:hidden' : undefined}
            />
          ) : resetLabel ? (
            <span
              data-usage-reset
              aria-label={formatResetsInCaption(resetsAt, now, intlLocale, t) ?? undefined}
              className="text-2xs text-muted-foreground @max-[340px]:hidden"
            >
              {resetLabel}
            </span>
          ) : null}
          {scoped && poolLabel ? (
            <span
              aria-hidden="true"
              className="text-2xs text-muted-foreground/50 @max-[380px]:hidden"
            >
              ·
            </span>
          ) : null}
          {poolLabel ? (
            <span className="max-w-24 truncate text-2xs text-muted-foreground" title={poolLabel}>
              {poolLabel}
            </span>
          ) : null}
        </span>
        {windowLabel ? (
          // Why minmax(0): the name must not add to the row's minimum width.
          <span
            data-usage-window
            className="grid grid-cols-[minmax(0,max-content)] text-muted-foreground @max-[340px]:hidden"
          >
            <span className="mr-2">
              {(scoped || resetLabel) && !poolLabel ? (
                <span aria-hidden="true" className="mr-2 text-muted-foreground/50">
                  ·
                </span>
              ) : null}
              {windowLabel}
            </span>
          </span>
        ) : null}
      </span>
      <UsageBar
        usedPercent={headline.window.usedPercent}
        display={display}
        className="h-[5px] w-[30px] shrink-0"
      />
      <UsageValue
        usedPercent={headline.window.usedPercent}
        display={display}
        className="w-9 shrink-0 text-right text-[12px] font-medium"
      />
    </span>
  )
}
