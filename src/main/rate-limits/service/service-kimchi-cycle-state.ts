import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { ensureKimchiUsageCredentialCurrent } from '../providers/kimchi/kimchi-usage-credentials'
import { hasKnownProvenanceChange } from './service-result-policy'
import {
  settleSiblingProviderResult,
  type SettledProviderResult
} from './service-sibling-provider-result'

/** The sibling batch's Kimchi reading, checked against the key saved now. */
export function settleKimchiCycleReading(
  settled: SettledProviderResult
): Promise<ProviderRateLimits> {
  return ensureKimchiUsageCredentialCurrent(settleSiblingProviderResult('kimchi', settled))
}

/** A gated fetch keeps the last reading unless the account changed; a known account change drops stale usage. */
export function resolveKimchiCycleState(
  fetchGated: boolean,
  fresh: ProviderRateLimits,
  previous: ProviderRateLimits | null,
  policy: {
    applyStalePolicy: (
      fresh: ProviderRateLimits,
      previous: ProviderRateLimits | null
    ) => ProviderRateLimits
    onSettled: (reading: ProviderRateLimits) => void
  }
): ProviderRateLimits | null {
  const accountChanged = hasKnownProvenanceChange(previous, fresh)
  if (!fetchGated) {
    policy.onSettled(fresh)
  }
  if (fetchGated && !accountChanged) {
    return previous
  }
  return accountChanged ? fresh : policy.applyStalePolicy(fresh, previous)
}
