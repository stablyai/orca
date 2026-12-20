import { cn } from '@/lib/class-names'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { normalizeUsagePercentageDisplay } from '../../../../../../shared/agent-usage/display/usage-percentage-display'
import type { ProviderRateLimits } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { formatTimeAgo } from '../../../status-bar/usage/provider-usage-labels'
import { formatUsagePercentageLabel } from '../../../status-bar/usage/usage-percentage-label'
import { formatLocalizedResetDuration } from '../../../status-bar/usage/usage-reset-caption'
import { useResetCountdownClock } from '../../../status-bar/usage/useResetCountdownClock'
import { UsageBar, UsageValue } from '../../../status-bar/usage/usage-meter'
import { UsageUnitLabel } from '../../../status-bar/usage/usage-unit-label'
import {
  antigravityQuotaHighlights,
  antigravityQuotaResetPassed,
  antigravityQuotaResetStatus,
  antigravityQuotaWindows,
  type AntigravityQuotaWindow
} from './antigravity-quota-snapshot'

type QuotaView = {
  windows: AntigravityQuotaWindow[]
  now: number
  display: ReturnType<typeof normalizeUsagePercentageDisplay>
  resetPassed: boolean
}

function useQuotaView(limits: ProviderRateLimits | null): QuotaView {
  const t = useTranslate()
  const windows = antigravityQuotaWindows(limits, t)
  const now = useResetCountdownClock(windows.map(({ window }) => window.resetsAt))
  const display = normalizeUsagePercentageDisplay(useAppStoreKey('usagePercentageDisplay'))
  return { windows, now, display, resetPassed: antigravityQuotaResetPassed(windows, now) }
}

function resetCaption(
  entry: AntigravityQuotaWindow,
  now: number,
  intlLocale: string,
  t: ReturnType<typeof useTranslate>
): { text: string; passed: boolean } {
  const status = antigravityQuotaResetStatus(entry.window, now)
  if (status === 'unknown') {
    return {
      text: t('accounts.antigravity.quotaResetUnknown', 'reset time unknown'),
      passed: false
    }
  }
  const duration = formatLocalizedResetDuration(entry.window.resetsAt, now, intlLocale)
  return duration === null
    ? { text: t('accounts.antigravity.quotaResetPassedShort', 'reset passed'), passed: true }
    : {
        text: t('auto.components.status.bar.InlineUsageBars.resetsIn', 'resets in {{duration}}', {
          duration
        }),
        passed: false
      }
}

function snapshotLabel(
  limits: ProviderRateLimits,
  cached: boolean,
  t: ReturnType<typeof useTranslate>
): string {
  const time = formatTimeAgo(limits.updatedAt, t)
  return cached
    ? t('accounts.antigravity.quotaCached', 'Cached · last read {{time}}', { time })
    : t('auto.components.status.bar.tooltip.updatedAgo', 'Updated {{time}}', { time })
}

/** Compact line on each saved-account row: the snapshot's age and its tightest 5h/weekly windows. */
export function AntigravityQuotaSummary({
  limits,
  cached
}: {
  limits: ProviderRateLimits | null
  cached: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const { windows, now, display, resetPassed } = useQuotaView(limits)
  if (!limits) {
    return (
      <span className="text-muted-foreground">
        {t('accounts.antigravity.quotaNoSnapshot', 'No cached quota snapshot yet')}
      </span>
    )
  }
  const stamp = resetPassed
    ? t('accounts.antigravity.quotaResetPassed', 'Reset passed — last read {{time}}', {
        time: formatTimeAgo(limits.updatedAt, t)
      })
    : snapshotLabel(limits, cached, t)
  const highlights = resetPassed ? [] : antigravityQuotaHighlights(windows)
  return (
    <span
      className={cn(
        'flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 tabular-nums',
        resetPassed && 'text-status-warning-foreground'
      )}
      title={new Date(limits.updatedAt).toLocaleString(intlLocale)}
    >
      <span>{stamp}</span>
      {highlights.map((entry) => {
        const caption = resetCaption(entry, now, intlLocale, t)
        return (
          <span key={entry.key} className="text-muted-foreground">
            {entry.label} {formatUsagePercentageLabel(entry.window.usedPercent, display, t)} ·{' '}
            {caption.text}
          </span>
        )
      })}
    </span>
  )
}

/** Full breakdown in the row's popover: every cached window, its percentage and reset countdown. */
export function AntigravityQuotaDetails({
  limits,
  cached
}: {
  limits: ProviderRateLimits | null
  cached: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const { windows, now, display, resetPassed } = useQuotaView(limits)
  if (!limits) {
    return (
      <div className="space-y-1.5">
        <div className="font-medium">
          {t('accounts.antigravity.quotaNoSnapshot', 'No cached quota snapshot yet')}
        </div>
        <div className="text-muted-foreground">
          {t(
            'accounts.antigravity.quotaNoSnapshotDetail',
            'Orca has not cached a quota reading for this account yet, so there is no last-updated time or reset time to show.'
          )}
        </div>
      </div>
    )
  }
  return (
    <div className="space-y-3">
      <div>
        <div className="flex items-center justify-between gap-2">
          <span
            className="text-muted-foreground"
            title={new Date(limits.updatedAt).toLocaleString(intlLocale)}
          >
            {snapshotLabel(limits, cached, t)}
          </span>
          <UsageUnitLabel display={display} />
        </div>
        {resetPassed ? (
          <div className="mt-1 text-status-warning-foreground">
            {t('accounts.antigravity.quotaResetPassed', 'Reset passed — last read {{time}}', {
              time: formatTimeAgo(limits.updatedAt, t)
            })}
          </div>
        ) : null}
      </div>
      {windows.length > 0 ? (
        <div className="space-y-2.5">
          {windows.map((entry) => {
            const caption = resetCaption(entry, now, intlLocale, t)
            return (
              <div
                key={entry.key}
                data-antigravity-quota-window={entry.label}
                className="space-y-1"
              >
                <div className="flex items-baseline justify-between gap-2">
                  <span className="min-w-0 truncate">{entry.label}</span>
                  <UsageValue
                    usedPercent={entry.window.usedPercent}
                    display={display}
                    className="shrink-0 font-semibold"
                  />
                </div>
                <UsageBar
                  usedPercent={entry.window.usedPercent}
                  display={display}
                  tone="health"
                  className="h-[6px] w-full"
                  trackClassName="bg-foreground/10"
                />
                <div
                  className={cn(
                    'text-[11px]',
                    caption.passed ? 'text-status-warning-foreground' : 'text-muted-foreground'
                  )}
                >
                  {caption.text}
                </div>
              </div>
            )
          })}
        </div>
      ) : (
        <div className="text-muted-foreground">
          {t('accounts.antigravity.quotaNoWindows', 'No quota windows in this snapshot')}
          {limits.error ? ` · ${limits.error}` : ''}
        </div>
      )}
      <div className="border-t border-border/70 pt-2 text-[11px] text-muted-foreground">
        {t(
          'accounts.antigravity.quotaCachedHint',
          "Orca's last cached reading; opening these details does not start a new quota check."
        )}
      </div>
    </div>
  )
}
