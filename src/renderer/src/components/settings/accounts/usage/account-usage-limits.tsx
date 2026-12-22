import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useNowSnapshot } from '@/lib/window-activity/use-now'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { normalizeUsagePercentageDisplay } from '../../../../../../shared/agent-usage/display/usage-percentage-display'
import { WEEKLY_WINDOW_MINUTES } from '../../../../../../shared/agent-usage/display/usage-provider-windows'
import type {
  ProviderRateLimits,
  RateLimitBucket,
  RateLimitWindow
} from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { validResetAt } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-reset-format'
import { selectAntigravitySummaryBuckets } from '../../../../../../shared/agent-usage/rate-limits/antigravity-usage-buckets'
import {
  shortUsageLabel,
  type UsageSection
} from '../../../status-bar/usage/usage-headline-sections'
import { formatBlockedUsageReason } from '../../../status-bar/usage/usage-blocked-reason'
import { getUsageHealthTone } from '../../../status-bar/usage/usage-health-tone'
import { UsageBar } from '../../../status-bar/usage/usage-meter'
import { formatUsagePercentageLabel } from '../../../status-bar/usage/usage-percentage-label'
import { formatSummaryPoolGroupLabel } from '../../../status-bar/usage/usage-pool-label'
import { formatResetAtCaption } from '../../../status-bar/usage/usage-reset-caption'
import { formatWindowLabel } from '../../../status-bar/usage/rate-limit-window-localized-label'

/** A period with no live limit: the one that reset there, or nothing. */
type ResetSlot = { label: string; window: null; reset?: RateLimitWindow }

export function useUsageDisplay(): ReturnType<typeof normalizeUsagePercentageDisplay> {
  return normalizeUsagePercentageDisplay(useAppStoreKey('usagePercentageDisplay'))
}

/** "5h Reset at 3:40 PM", where a provider's numbers were until all of them reset. */
export function LastResetUsage({
  label,
  window,
  now,
  className
}: {
  /** Omitted where a title already names the limit. */
  label?: string
  window: RateLimitWindow
  now: number
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  return (
    <span className={cn('flex flex-wrap gap-x-1.5 text-xs tabular-nums', className)}>
      {label ? <span className="text-muted-foreground">{label}</span> : null}
      <span className="text-foreground">{formatResetAtCaption(window, now, intlLocale, t)}</span>
    </span>
  )
}

/** The latest limit of this length to reset, named after its own pool. */
function lastResetSlot(
  observed: ProviderRateLimits | null,
  minutes: number,
  now: number,
  t: Translate | undefined
): ResetSlot | null {
  let last: { bucket: RateLimitBucket; at: number } | null = null
  for (const bucket of selectAntigravitySummaryBuckets(observed?.buckets ?? [])) {
    const at = validResetAt(bucket.resetsAt)
    if (bucket.windowMinutes === minutes && at !== null && at <= now && at > (last?.at ?? 0)) {
      last = { bucket, at }
    }
  }
  return observed && last
    ? {
        window: null,
        label: shortUsageLabel(
          observed,
          { label: last.bucket.name, window: last.bucket },
          false,
          t
        ),
        reset: last.bucket
      }
    : null
}

export function accountUsageWindows(
  limits: ProviderRateLimits,
  headline: UsageSection,
  observed: ProviderRateLimits | null,
  now: number,
  t?: Translate
): (UsageSection | ResetSlot)[] {
  if (limits.provider === 'antigravity' && limits.buckets?.length) {
    // Keep each period in place even when agy omits one. Account details show all pools.
    const periods = [300, WEEKLY_WINDOW_MINUTES]
    const pools = selectAntigravitySummaryBuckets(limits.buckets)
      .filter((bucket) => periods.includes(bucket.windowMinutes))
      .sort((a, b) => b.usedPercent - a.usedPercent)
    const first = pools[0]
    if (!first) {
      return [headline]
    }
    const group = formatSummaryPoolGroupLabel(limits, first)
    return periods.map((minutes) => {
      const window = pools.find((bucket) => bucket.windowMinutes === minutes)
      return window
        ? { window, label: window.name }
        : (lastResetSlot(observed, minutes, now, t) ?? {
            window: null,
            label: `${group ?? ''} ${formatWindowLabel(minutes)}`.trim()
          })
    })
  }
  return limits.weekly && limits.session
    ? [
        { window: limits.weekly, label: '' },
        { window: limits.session, label: '' }
      ]
    : [headline]
}

export function AccountLimit({
  limits,
  section,
  display,
  blocker
}: {
  limits: ProviderRateLimits
  section: UsageSection
  display: ReturnType<typeof useUsageDisplay>
  blocker: UsageSection['window'] | undefined
}) {
  const t = useTranslate()
  const blockedReason = useNowSnapshot(
    60_000,
    (now) => formatBlockedUsageReason(limits, blocker, now, t),
    blocker !== undefined
  )
  const { usedPercent } = section.window
  const stale = limits.status === 'error' || !Number.isFinite(usedPercent)
  const tone = getUsageHealthTone(usedPercent)
  const period =
    section.window === limits.weekly
      ? t('auto.components.status.bar.tooltip.252c096536', 'Weekly')
      : shortUsageLabel(limits, section, false, t)
  return (
    <span
      className={cn(
        'col-span-3 grid min-w-0 grid-cols-subgrid items-center text-left',
        blocker && 'opacity-50'
      )}
      title={blockedReason ?? undefined}
    >
      <span className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">{period}</span>
      {stale ? (
        <span className="col-span-2 text-right text-status-warning-foreground">
          {t('resourceManager.stale', 'Stale')}
        </span>
      ) : (
        <>
          <UsageBar
            usedPercent={usedPercent}
            display={display}
            tone={blocker ? 'plain' : 'health'}
            className="h-1 w-full motion-reduce:[&>span]:transition-none"
            trackClassName="bg-foreground/10"
          />
          <span
            className={cn(
              'text-right font-medium [overflow-wrap:anywhere]',
              tone === 'healthy' && 'text-foreground',
              tone === 'warning' && 'text-status-warning-foreground',
              tone === 'urgent' && 'text-destructive'
            )}
          >
            {formatUsagePercentageLabel(usedPercent, display, t)}
          </span>
        </>
      )}
    </span>
  )
}
