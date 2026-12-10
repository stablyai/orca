import { RateLimitServiceInactiveAccounts } from './service-inactive-accounts'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import { indexAccountUsageObservations } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'

export abstract class RateLimitServiceUsageReadings extends RateLimitServiceInactiveAccounts {
  /** The home and auth provenance the selected host-runtime reading was taken under. */
  usageReadingAccount(provider: 'claude' | 'codex'): { home: string; provenance: string } | null {
    return this.usageReadingAccounts[provider] ?? null
  }

  /** One provider's applied reading, without the snapshot work `getState` does. */
  usageReading(provider: 'claude' | 'codex'): ProviderRateLimits | null {
    const current = this.state[provider]
    return current === providerDisabledUsageSnapshot(provider)
      ? this.providerUsageGate.peekSuspendedReading(provider)
      : current
  }

  /** Account recovery uses only attributed data already in memory. */
  cachedAccountUsage(provider: 'claude' | 'codex', forSwitch = false) {
    if (!forSwitch && !this.isProviderUsageEnabled(provider)) {
      return indexAccountUsageObservations<ProviderRateLimits>(null, [])
    }
    const inactive = provider === 'claude' ? this.inactiveClaudeCache : this.inactiveCodexCache
    return indexAccountUsageObservations(
      this.usageReading(provider),
      [...inactive].map(([accountId, rateLimits]) => ({ accountId, rateLimits }))
    )
  }

  /** When an automatic read of each provider was last admitted, and which account's reading
   *  source the service held then; it counts only for that account. */
  private readonly automaticReadingAt: Partial<
    Record<
      'claude' | 'codex',
      { at: number; source: { home: string; provenance: string } | undefined }
    >
  > = {}

  /** An automatic, non-forced read of one provider's selected account. It waits out Retry-After
   *  and the failure backoff the poller keeps; with `notWithinMs` it also waits while a reading
   *  or an admitted automatic read of that account is that recent, however many callers ask.
   *  Returns whether it started a read. */
  requestUsageReading(
    provider: 'claude' | 'codex',
    options: { notWithinMs?: number } = {}
  ): boolean {
    return !this.providerUsageGate.isPaused() && this.startUsageReading(provider, options, false)
  }

  requestUsageRecoveryReading(
    provider: 'claude' | 'codex',
    options: { notWithinMs?: number } = {}
  ): boolean {
    return this.startUsageReading(provider, options, true)
  }

  private startUsageReading(
    provider: 'claude' | 'codex',
    options: { notWithinMs?: number },
    explicit: boolean
  ): boolean {
    if (provider === 'claude' && !this.isClaudeOAuthUsageEnabled()) {
      return false
    }
    const limits = this.usageReading(provider)
    const now = Date.now()
    if (this.isFetching || this.isRetryAfterActive(limits)) {
      return false
    }
    if (limits?.status === 'error' && !this.failureRetryDue(provider, now)) {
      return false
    }
    if (options.notWithinMs !== undefined) {
      const checkedAt = limits?.status === 'ok' ? this.providerCheckedAt(provider, limits) : null
      const admitted = this.automaticReadingAt[provider]
      // After a switch, another account's read says nothing about this one.
      const sameAccount = admitted?.source === this.usageReadingAccounts[provider]
      const last = Math.max(
        (sameAccount && admitted?.at) || Number.NEGATIVE_INFINITY,
        checkedAt ?? Number.NEGATIVE_INFINITY
      )
      if (now - last < options.notWithinMs) {
        return false
      }
    }
    this.automaticReadingAt[provider] = { at: now, source: this.usageReadingAccounts[provider] }
    // Starts the failure clock as the poller's own retries do.
    this.lastActiveFailureRetryAtByProvider[provider] = now
    // Existing native chats recovering from a quota hold still need reads even if their TUI is disabled.
    void (
      provider === 'claude'
        ? this.fetchClaudeOnly({ allowDisabled: true, explicit })
        : this.fetchCodexOnly({ allowDisabled: true, explicit })
    ).catch(() => {})
    return true
  }
}
