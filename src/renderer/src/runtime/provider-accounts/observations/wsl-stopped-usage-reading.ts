import { hasUsageData } from '#shared/agent-usage/display/usage-provider-windows'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { withoutResetWindows } from '#shared/agent-usage/rate-limits/without-reset-windows'
import { isWslDistroNotRunningRefusal } from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'

/** Same limit as main's for a failed read of the desktop's own usage. */
export const STOPPED_WSL_USAGE_KEPT_MS = 30 * 60 * 1000

export function isStoppedWslUsage(reading: ProviderRateLimits | null | undefined): boolean {
  return isWslDistroNotRunningRefusal(reading?.error)
}

/** The last reading under the refusal's reason, or null once it is too old or its windows reset. */
export function usageKeptWhileStopped(
  previous: ProviderRateLimits | null,
  refusal: ProviderRateLimits,
  now: number
): ProviderRateLimits | null {
  if (!previous || now - previous.updatedAt > STOPPED_WSL_USAGE_KEPT_MS) {
    return null
  }
  const current = withoutResetWindows(previous, now)
  return hasUsageData(current) ? { ...current, status: 'error', error: refusal.error } : null
}
