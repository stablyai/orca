import { createHash } from 'node:crypto'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../shared/agent-usage/rate-limits/rate-limit-types'

// The poller copies result objects but keeps their windows. Identity never leaves this host.
const identities = new WeakMap<RateLimitWindow, string>()

function fingerprint(identity: string): string {
  return createHash('sha256').update(identity).digest('hex')
}

export function identifyQuotaReading(
  reading: ProviderRateLimits,
  identity: string
): ProviderRateLimits {
  const window = reading.session ?? reading.weekly ?? reading.monthly
  if (window) {
    identities.set(window, fingerprint(identity))
  }
  return reading
}

export function quotaReadingMatches(reading: ProviderRateLimits, identity: string): boolean {
  const window = reading.session ?? reading.weekly ?? reading.monthly
  return !!window && identities.get(window) === fingerprint(identity)
}
