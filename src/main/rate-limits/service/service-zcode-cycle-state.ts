import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'

/** The sibling batch's ZCode slot: a key replaced mid-refresh drops the reading, and a config
 *  change or another account's error replaces stale usage instead of keeping it. */
export function resolveZcodeCycleState(input: {
  shouldApply: boolean
  configChanged: boolean
  settled: ProviderRateLimits
  /** Whether the settled reading still matches the saved plan key. */
  isCredentialCurrent: (reading: ProviderRateLimits) => boolean
  previous: ProviderRateLimits | null
  current: ProviderRateLimits | null
  applyStalePolicy: (
    fresh: ProviderRateLimits,
    previous: ProviderRateLimits | null
  ) => ProviderRateLimits
  onSettled: (reading: ProviderRateLimits) => void
}): ProviderRateLimits | null {
  if (!input.shouldApply) {
    return input.current
  }
  const zcode = input.isCredentialCurrent(input.settled)
    ? input.settled
    : {
        ...input.settled,
        status: 'unavailable' as const,
        session: null,
        weekly: null,
        monthly: null,
        error: 'ZCode Coding Plan account changed during refresh'
      }
  input.onSettled(zcode)
  const previousAccount = input.previous?.usageMetadata?.authProvenance
  const sameAccount =
    previousAccount !== undefined && previousAccount === zcode.usageMetadata?.authProvenance
  if (input.configChanged || (zcode.status === 'error' && !sameAccount)) {
    return zcode
  }
  return input.applyStalePolicy(zcode, input.previous)
}
