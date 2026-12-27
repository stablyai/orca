import { indexAccountUsageObservations } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ActiveReadings } from './active-readings'
import type { ClaudeUsageAccount } from './claude-usage-account'
import type { CodexUsageAccount } from './codex-usage-account'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import { isRetryAfterActive, type FailureBackoff } from './failure-backoff'
import type { InactiveClaudeUsage } from './inactive-claude-usage'
import type { InactiveCodexUsage } from './inactive-codex-usage'
import type { ProviderUsageGate } from './provider-usage-gate'
import { canRequestUsageReading, type AutomaticReadingMark } from './service-claude-freshness'
import type { SharedFetchQueue } from './shared-fetch-queue'
import type { UsageReadingSource } from './usage-reading-source'
import type { UsageRefreshPlan } from './usage-refresh-plan'

/** What account switching and limit recovery ask about Claude and Codex usage. */
export class AccountUsageRequests {
  /** When an automatic read of each provider was last admitted, and which account's reading
   *  source the service held then; it counts only for that account. */
  private readonly automaticReadingAt: Partial<Record<'claude' | 'codex', AutomaticReadingMark>> =
    {}

  constructor(
    private readonly deps: {
      gate: ProviderUsageGate
      readings: ActiveReadings
      backoff: FailureBackoff
      claude: ClaudeUsageAccount
      codex: CodexUsageAccount
      inactiveClaude: InactiveClaudeUsage
      inactiveCodex: InactiveCodexUsage
      queue: SharedFetchQueue
      plan: UsageRefreshPlan
    }
  ) {}

  /** One provider's applied reading, without the snapshot work `getState` does. */
  reading(provider: 'claude' | 'codex'): ProviderRateLimits | null {
    const current = this.deps.readings.current[provider]
    return current === providerDisabledUsageSnapshot(provider)
      ? this.deps.gate.peekSuspendedReading(provider)
      : current
  }

  /** The home and auth provenance the selected host-runtime reading was taken under. */
  readingSource(provider: 'claude' | 'codex'): UsageReadingSource | null {
    return this.deps[provider].readingSource ?? null
  }

  /** Account recovery uses only attributed data already in memory. */
  cached(provider: 'claude' | 'codex', forSwitch = false) {
    const { gate, inactiveClaude, inactiveCodex } = this.deps
    if (!forSwitch && !gate.isEnabled(provider)) {
      return indexAccountUsageObservations<ProviderRateLimits>(null, [])
    }
    const inactive = provider === 'claude' ? inactiveClaude.cache : inactiveCodex.cache
    return indexAccountUsageObservations(
      this.reading(provider),
      [...inactive].map(([accountId, rateLimits]) => ({ accountId, rateLimits }))
    )
  }

  /** An automatic, non-forced read of one provider's selected account. It waits out Retry-After
   *  and the failure backoff the poller keeps; with `notWithinMs` it also waits while a reading
   *  or an admitted automatic read of that account is that recent, however many callers ask.
   *  Returns whether it started a read. */
  request(provider: 'claude' | 'codex', options: { notWithinMs?: number } = {}): boolean {
    const { claude, queue, plan, backoff } = this.deps
    if (provider === 'claude' && !claude.isOAuthEnabled()) {
      return false
    }
    const limits = this.reading(provider)
    const now = Date.now()
    if (queue.isFetching || isRetryAfterActive(limits)) {
      return false
    }
    const checked = limits ? plan.checkedAt(provider, limits) : null
    const [due, adm, src] = [
      backoff.retryDue(provider, now),
      this.automaticReadingAt[provider],
      this.deps[provider].readingSource
    ]
    if (
      !canRequestUsageReading(provider, limits, now, checked, due, adm, src, options.notWithinMs)
    ) {
      return false
    }
    this.automaticReadingAt[provider] = { at: now, source: this.deps[provider].readingSource }
    // Starts the failure clock as the poller's own retries do.
    backoff.lastRetryAt[provider] = now
    // Existing native chats recovering from a quota hold still need reads even if their TUI is disabled.
    void (
      provider === 'claude'
        ? queue.fetchClaude({ allowDisabled: true })
        : queue.fetchCodex({ allowDisabled: true })
    ).catch(() => {})
    return true
  }
}
