import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'

export const CODEX_RESET_REFRESH_RETRIES = 3
const CODEX_RESET_REFRESH_DELAY_MS = 250

export function waitForCodexResetRefresh(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, CODEX_RESET_REFRESH_DELAY_MS))
}

export function codexResetUsageVisible(
  fresh: ProviderRateLimits,
  previous: ProviderRateLimits | null
): boolean {
  if (fresh.status !== 'ok') {
    return false
  }
  if (!previous) {
    return (fresh.session?.usedPercent ?? 0) <= 0 && (fresh.weekly?.usedPercent ?? 0) <= 0
  }
  const sessionImproved =
    fresh.session !== null &&
    (previous.session === null || fresh.session.usedPercent < previous.session.usedPercent)
  const weeklyImproved =
    fresh.weekly !== null &&
    (previous.weekly === null || fresh.weekly.usedPercent < previous.weekly.usedPercent)
  return sessionImproved || weeklyImproved
}
