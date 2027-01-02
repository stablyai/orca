import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'

/** Captures Grok's auth.json fingerprint before reading so concurrent login changes remain detectable. */
export async function fetchGrokUsageWithCredentialWatch(
  signal: AbortSignal,
  watchCredential: (signal: AbortSignal) => Promise<void>,
  onAuthConfigured: (configured: boolean) => void
): Promise<ProviderRateLimits> {
  if (signal.aborted) {
    return providerDisabledUsageSnapshot('grok')
  }
  const [{ readGrokAuthSession }, { fetchGrokRateLimits }] = await Promise.all([
    import('../providers/grok/grok-auth'),
    import('../providers/grok/grok-fetcher')
  ])
  if (signal.aborted) {
    return providerDisabledUsageSnapshot('grok')
  }
  await watchCredential(signal)
  if (signal.aborted) {
    return providerDisabledUsageSnapshot('grok')
  }
  const authReadResult = readGrokAuthSession()
  onAuthConfigured(authReadResult.status === 'ok')
  return fetchGrokRateLimits({ signal, authReadResult })
}
