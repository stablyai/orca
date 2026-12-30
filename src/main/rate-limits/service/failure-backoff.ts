import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type {
  CredentialChangeWatcher,
  CredentialWatchedProvider
} from './credential-change-fingerprint'
import { failureRetryThrottleMs } from './service-poll-scheduler'
import {
  INDIVIDUALLY_REFRESHABLE_PROVIDERS,
  MAX_ACTIVE_FAILURE_STREAK,
  MIN_REFETCH_MS,
  type ActiveRateLimitProvider
} from './service-types'

export function isWithinRefetchLimit(since: number): boolean {
  const elapsed = Date.now() - since
  return elapsed >= 0 && elapsed < MIN_REFETCH_MS
}

// Retry-After remains binding even when live posts restore ok display; early polls waste budget and prolong 429s.
export function isRetryAfterActive(limits: ProviderRateLimits | null): boolean {
  return Boolean(limits?.usageMetadata?.retryAtMs && limits.usageMetadata.retryAtMs > Date.now())
}

// User refreshes can bypass automated Retry-After and interactive sign-in holds.
export function shouldSkipAutomatedFetch(
  provider: ActiveRateLimitProvider,
  limits: ProviderRateLimits | null
): boolean {
  return (
    (provider === 'claude' ||
      provider === 'antigravity' ||
      provider === 'cursor' ||
      provider === 'mistral-vibe') &&
    isRetryAfterActive(limits)
  )
}

const zeroPerProvider = (): Record<ActiveRateLimitProvider, number> => ({
  claude: 0,
  codex: 0,
  gemini: 0,
  'opencode-go': 0,
  kimi: 0,
  minimax: 0,
  grok: 0,
  antigravity: 0,
  cursor: 0,
  copilot: 0,
  zcode: 0,
  muse: 0,
  deepseek: 0,
  codebuddy: 0,
  'mistral-vibe': 0
})

/** How often each provider has failed in a row, and when it may be retried automatically. */
export class FailureBackoff {
  // Coalesce focus/show/restore bursts into provider-throttled retries.
  readonly lastRetryAt = zeroPerProvider()
  // Failures increase activation backoff; success/unavailable resets it.
  readonly streaks = zeroPerProvider()

  constructor(private readonly credentialWatcher: CredentialChangeWatcher) {}

  track(provider: ActiveRateLimitProvider, fresh: ProviderRateLimits): void {
    if (fresh.status === 'error') {
      if (!INDIVIDUALLY_REFRESHABLE_PROVIDERS.has(provider)) {
        this.lastRetryAt[provider] = Date.now()
      }
      this.streaks[provider] = Math.min(this.streaks[provider] + 1, MAX_ACTIVE_FAILURE_STREAK)
      return
    }
    if (fresh.status === 'ok' || fresh.status === 'unavailable') {
      this.streaks[provider] = 0
    }
  }

  trackWatched(
    provider: CredentialWatchedProvider,
    reading: ProviderRateLimits,
    options?: { keepWatcherOnSuccess?: boolean }
  ): void {
    this.track(provider, reading)
    if (reading.status === 'ok' && !options?.keepWatcherOnSuccess) {
      this.credentialWatcher.clear(provider)
    }
  }

  /** Whether a failing provider's backoff allows another automatic read now. */
  retryDue(p: ActiveRateLimitProvider, now: number): boolean {
    const dt = now - this.lastRetryAt[p]
    return dt < 0 || dt >= failureRetryThrottleMs(p, this.streaks[p])
  }
}
