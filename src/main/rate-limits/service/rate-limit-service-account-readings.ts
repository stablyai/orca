import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { createRateLimitServiceParts } from './rate-limit-service-parts'

type Parts = ReturnType<typeof createRateLimitServiceParts>

export function deleteAccountReadingsForParts(
  parts: Parts,
  provider: ProviderRateLimits['provider'],
  accountId: string,
  hostId?: string
): void {
  if (provider === 'antigravity') {
    parts.antigravity.accounts.snapshotGeneration += 1
  }
  parts.history.deleteAccount(provider, accountId, hostId)
}
