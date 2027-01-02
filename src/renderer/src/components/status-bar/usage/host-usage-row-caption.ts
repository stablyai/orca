import type { Translate } from '@/i18n/use-translate'
import { formatResetCreditExpiry, getWindowSections } from './provider-usage-labels'
import type { HostUsageRow } from './host-usage-rows'

/** The account, selection and freshness notes shown under one All hosts row. */
export function hostUsageRowCaption(
  row: HostUsageRow,
  t: Translate,
  locale: string,
  now: number,
  rosterPending: boolean
): string | null {
  const reading = row.resetReading
  const sections = reading
    ? [
        ...getWindowSections({ ...reading, buckets: [] }, t),
        ...(reading.buckets?.length
          ? getWindowSections(
              { ...reading, session: null, weekly: null, fableWeekly: null, monthly: null },
              t
            )
          : [])
      ]
    : []
  const resetWindows = [
    ...new Set(
      sections
        .filter(({ window }) => window?.resetsAt != null && window.resetsAt <= now)
        .map(({ label }) => label)
    )
  ].join(', ')
  const credits = row.limits.rateLimitResetCredits?.availableCount ?? 0
  return (
    [
      row.nativeSnapshot ? 'Windows' : null,
      row.accountLabel ??
        (row.limits.provider === 'claude' || row.limits.provider === 'codex'
          ? t('usage.allHosts.unknownAccount', 'Unknown account')
          : null),
      row.selectionUnknown
        ? rosterPending
          ? t('usage.allHosts.selectionUpdating', 'Selection updating')
          : t('usage.allHosts.selectionUnavailable', 'Selection unavailable')
        : row.inactive
          ? t('usage.allHosts.notSelected', 'not selected')
          : null,
      row.limits.provider === 'claude' || row.limits.provider === 'codex'
        ? row.usageElsewhere
          ? t('usage.allHosts.usageElsewhere', 'Usage unavailable while a WSL runtime is selected')
          : row.lastUpdatedAt
            ? t('auto.components.stats.usageFormatters.updatedAt', 'Updated {{time}}', {
                time: new Date(row.lastUpdatedAt).toLocaleString(locale, {
                  year: 'numeric',
                  month: 'short',
                  day: 'numeric',
                  hour: 'numeric',
                  minute: '2-digit'
                })
              })
            : t('auto.components.status.bar.tooltip.notYetUpdated', 'Not yet updated')
        : null,
      row.snapshotState === 'reset'
        ? t('usage.allHosts.awaitingRefresh', '{{windows}} awaiting refresh', {
            windows: resetWindows
          })
        : null,
      row.creditsExpired
        ? t('usage.allHosts.creditsAwaitingRefresh', 'Reset credits awaiting refresh')
        : null,
      row.snapshotState === 'stale' ? t('usage.allHosts.stale', 'Stale') : null,
      row.snapshotState === 'error'
        ? t('auto.components.status.bar.tooltip.e740f92596', 'Refresh failed')
        : null,
      credits > 0
        ? t(
            'auto.components.status.bar.tooltip.rateLimitResetsAvailable',
            '{{count}} resets available',
            {
              count: credits,
              defaultValue_one: '{{count}} reset available'
            }
          )
        : null,
      credits > 0
        ? formatResetCreditExpiry(
            row.limits.rateLimitResetCredits?.nextExpiresAt,
            credits,
            t
          )?.replace(/^\p{Lu}/u, (letter) => letter.toLocaleLowerCase(locale))
        : null
    ]
      .filter(Boolean)
      .join(' · ') || null
  )
}
