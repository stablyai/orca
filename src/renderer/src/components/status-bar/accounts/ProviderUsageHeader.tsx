import React from 'react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { isCodexUsageSignInRequired } from '#shared/agent-accounts/codex/codex-auth-errors'
import { useNowSnapshot } from '@/lib/window-activity/use-now'
import { getEarlierReadingLabel } from '#shared/agent-usage/status-copy/earlier-reading-copy'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  getProviderDisplayName,
  hasUsageData
} from '#shared/agent-usage/display/usage-provider-windows'
import { formatTimeAgo, ProviderIcon } from '../usage/provider-usage-labels'
import { UsageRefreshButton } from '../usage/UsageRefreshButton'
import { UsageDisplayToggle } from '../usage/usage-meter'

/** Readings without plan windows have nothing to count or date. */
function hidesUsageMeterControls(p: ProviderRateLimits): boolean {
  return (
    Boolean(p.usageMetadata?.chatBilledMethod || p.usageMetadata?.apiKeyBilling) ||
    p.status === 'unavailable' ||
    !hasUsageData(p) ||
    (p.status === 'error' && isCodexUsageSignInRequired(p))
  )
}

/** The account popover's one line: agent icon, age and refresh, then Used/Left at the far end. */
export function ProviderUsageHeader({
  p,
  onRefresh,
  isRefreshing,
  hasSavedLimits = false
}: {
  p: ProviderRateLimits
  onRefresh?: () => void
  isRefreshing: boolean
  hasSavedLimits?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const providerName = getProviderDisplayName(p.provider)
  const hideControls = hidesUsageMeterControls(p)
  const earlier = getEarlierReadingLabel(p, t, intlLocale)
  const time = useNowSnapshot(
    60_000,
    () => (p.updatedAt ? formatTimeAgo(p.updatedAt, t) : null),
    !hideControls && !earlier && Boolean(p.updatedAt)
  )
  const age =
    earlier ??
    (time
      ? t('auto.components.status.bar.tooltip.updatedAgo', 'Updated {{time}}', { time })
      : t('auto.components.status.bar.tooltip.notYetUpdated', 'Not yet updated'))
  return (
    <div className="@container shrink-0">
      <div className="flex h-9 items-center gap-1 pr-1 pl-2.5 text-xs text-muted-foreground">
        <span role="img" aria-label={providerName} title={providerName} className="mr-1 shrink-0">
          <ProviderIcon provider={p.provider} size={14} />
        </span>
        {hideControls ? null : (
          <span
            // The refresh tooltip repeats the age; without one, this is its only place.
            title={onRefresh ? undefined : age}
            className={cn(
              'grid min-w-0 *:col-start-1 *:row-start-1 *:truncate',
              onRefresh && '@max-[240px]:hidden'
            )}
          >
            {/* Why kept while refreshing: its width holds the refresh button in place. */}
            <span className={isRefreshing ? 'invisible' : undefined}>{age}</span>
            {isRefreshing ? (
              <span>
                {t('auto.components.status.bar.UsageRosterPanel.refreshing', 'Refreshing…')}
              </span>
            ) : null}
          </span>
        )}
        {onRefresh ? (
          <UsageRefreshButton
            providerName={providerName}
            isRefreshing={isRefreshing}
            onRefresh={onRefresh}
            detail={hideControls ? undefined : age}
          />
        ) : null}
        <span className="ml-auto shrink-0">
          {hideControls && !hasSavedLimits ? null : (
            <UsageDisplayToggle provider={p.provider} asMenuItem />
          )}
        </span>
      </div>
    </div>
  )
}
