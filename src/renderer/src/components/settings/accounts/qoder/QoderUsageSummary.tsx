import { AlertTriangle, Loader2 } from 'lucide-react'
import type { ProviderRateLimits } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { normalizeUsagePercentageDisplay } from '../../../../../../shared/agent-usage/display/usage-percentage-display'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { recomputeOn } from '@/lib/recompute-on'
import { Badge } from '../../../ui/badge'
import { UsageBar, UsageValue } from '../../../status-bar/usage/usage-meter'
import { formatResetsInCaption } from '../../../status-bar/usage/usage-reset-caption'
import { formatTimeAgo } from '../../../status-bar/usage/provider-usage-panel'
import { useResetCountdownClock } from '../../../status-bar/usage/useResetCountdownClock'

export function QoderUsageSummary({
  limits
}: {
  limits: ProviderRateLimits | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const display = normalizeUsagePercentageDisplay(useAppStore((s) => s.usagePercentageDisplay))
  const now = useResetCountdownClock(limits?.buckets?.map((bucket) => bucket.resetsAt) ?? [])

  if (!limits || limits.status === 'idle') {
    return null
  }
  if (limits.status === 'fetching' && !(limits.buckets && limits.buckets.length > 0)) {
    return (
      <div className="flex items-center gap-2 rounded-md border border-border/70 bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
        <Loader2 className="size-3.5 shrink-0 animate-spin" />
        <span>{t('accounts.qoder.fetchingUsage', 'Checking Qoder usage…')}</span>
      </div>
    )
  }
  if (limits.status === 'error' && !(limits.buckets && limits.buckets.length > 0)) {
    return (
      <div className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
        <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
        <span>{limits.error ?? t('accounts.qoder.usageError', 'Could not read Qoder usage.')}</span>
      </div>
    )
  }
  if (limits.status === 'unavailable' || !limits.buckets?.length) {
    return null
  }

  const updatedAt = limits.updatedAt
  const updatedLabel =
    limits.status === 'fetching'
      ? t('accounts.qoder.refreshing', 'Refreshing…')
      : updatedAt
        ? t('auto.components.status.bar.tooltip.updatedAgo', 'Updated {{time}}', {
            time: recomputeOn([now], () => formatTimeAgo(updatedAt, t))
          })
        : null

  return (
    <div className="space-y-2.5 rounded-md border border-border/70 bg-muted/20 px-3 py-2.5 text-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="font-medium text-foreground">
            {t('accounts.qoder.activeUsageTitle', 'Active account usage')}
          </span>
          {limits.planType ? <Badge variant="outline">{limits.planType}</Badge> : null}
        </div>
        {updatedLabel ? (
          <span className="text-[11px] text-muted-foreground">{updatedLabel}</span>
        ) : null}
      </div>
      <div className="space-y-2">
        {limits.buckets.map((bucket) => {
          const caption = formatResetsInCaption(bucket.resetsAt, now, intlLocale, t)
          return (
            <div key={bucket.name} className="space-y-1">
              <div className="flex items-baseline justify-between gap-2">
                <span className="min-w-0 truncate">
                  <span className="font-medium text-foreground">{bucket.name}</span>
                  {caption ? (
                    <span className="text-muted-foreground">{` · ${caption}`}</span>
                  ) : null}
                </span>
                <UsageValue
                  usedPercent={bucket.quotaUnavailable ? null : bucket.usedPercent}
                  display={display}
                  className="shrink-0 font-semibold text-foreground"
                />
              </div>
              <UsageBar
                usedPercent={bucket.quotaUnavailable ? null : bucket.usedPercent}
                display={display}
                tone="health"
                className="h-[6px] w-full"
                trackClassName="bg-foreground/10"
              />
            </div>
          )
        })}
      </div>
    </div>
  )
}
