import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'

export type KimiOnlyUsageHost = {
  isEnabled: () => boolean
  providerSignal: () => AbortSignal
  getCurrent: () => ProviderRateLimits | null
  withFetchingStatus: (previous: ProviderRateLimits | null) => ProviderRateLimits
  fetchKimi: (signal: AbortSignal) => Promise<ProviderRateLimits>
  applyStalePolicy: (
    fresh: ProviderRateLimits,
    previous: ProviderRateLimits | null
  ) => ProviderRateLimits
  onBeforeFetch: (next: ProviderRateLimits) => void
  onSettled: (reading: ProviderRateLimits) => void
  onApplied: (next: ProviderRateLimits) => void
}

export async function runKimiOnlyUsageCycle(
  host: KimiOnlyUsageHost,
  signal: AbortSignal,
  options?: { allowDisabled?: boolean }
): Promise<void> {
  if (signal.aborted) {
    return
  }
  const allowDisabled = options?.allowDisabled === true
  if (!allowDisabled && !host.isEnabled()) {
    host.onApplied(providerDisabledUsageSnapshot('kimi'))
    return
  }
  const providerSignal = host.providerSignal()
  const kimiSignal = allowDisabled ? signal : AbortSignal.any([signal, providerSignal])
  const previous = host.getCurrent()
  host.onBeforeFetch(host.withFetchingStatus(previous))
  const kimi = await host.fetchKimi(kimiSignal).catch((err): ProviderRateLimits => ({
    provider: 'kimi',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error: err instanceof Error ? err.message : 'Unknown error',
    status: 'error'
  }))
  if (signal.aborted || (!allowDisabled && (providerSignal.aborted || !host.isEnabled()))) {
    return
  }
  host.onSettled(kimi)
  host.onApplied(host.applyStalePolicy(kimi, previous))
}
