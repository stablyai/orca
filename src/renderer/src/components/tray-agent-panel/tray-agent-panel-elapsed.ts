import { formatUiNarrowDuration } from '@/i18n/relative-time-format'

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS

/** Compact age of the current state in the UI locale's narrow units: <1m, 12m, 1h 5m in English. */
export function formatTrayAgentElapsed(since: number, now: number, intlLocale?: string): string {
  const elapsed = Math.max(0, now - since)
  if (elapsed < MINUTE_MS) {
    return `<${formatUiNarrowDuration(1, 'minute', intlLocale)}`
  }
  if (elapsed < HOUR_MS) {
    return formatUiNarrowDuration(Math.floor(elapsed / MINUTE_MS), 'minute', intlLocale)
  }
  const hours = formatUiNarrowDuration(Math.floor(elapsed / HOUR_MS), 'hour', intlLocale)
  const minutes = Math.floor((elapsed % HOUR_MS) / MINUTE_MS)
  return minutes > 0 ? `${hours} ${formatUiNarrowDuration(minutes, 'minute', intlLocale)}` : hours
}
