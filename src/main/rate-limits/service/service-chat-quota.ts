import { RateLimitServiceInactiveAccounts } from './service-inactive-accounts'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'

export abstract class RateLimitServiceChatQuota extends RateLimitServiceInactiveAccounts {
  private readonly chatCodexReadAt = new Map<string, number>()
  private chatCodexReadInFlight = false

  readInactiveCodexUsage(accountId: string): ProviderRateLimits | null {
    return this.inactiveCodexCache.get(accountId) ?? null
  }

  requestInactiveCodexUsage(accountId: string, notWithinMs = 60_000): boolean {
    const reading = this.readInactiveCodexUsage(accountId)
    const now = Date.now()
    if (
      this.chatCodexReadInFlight ||
      this.inactiveCodexFetchInFlight ||
      this.inactiveCodexFetching.has(accountId) ||
      this.isRetryAfterActive(reading) ||
      now - Math.max(this.chatCodexReadAt.get(accountId) ?? 0, reading?.updatedAt ?? 0) <
        notWithinMs
    ) {
      return false
    }
    const account = this.inactiveCodexAccountsResolver?.().find((entry) => entry.id === accountId)
    if (!account) {
      return false
    }
    this.chatCodexReadAt.set(accountId, now)
    this.chatCodexReadInFlight = true
    const generation = this.inactiveCodexAccountsGeneration
    const controller = this.beginFetchCycle()
    void Promise.resolve()
      .then(() => account.resolveHome())
      .then(async (home) => {
        if (
          home.kind === 'ready' &&
          !controller.signal.aborted &&
          generation === this.inactiveCodexAccountsGeneration
        ) {
          await this.readInactiveCodexAccount(
            account,
            { ...home, backendUsageOnly: true },
            generation,
            controller.signal
          )
        }
      })
      .catch(() => {})
      .finally(() => {
        this.chatCodexReadInFlight = false
        this.finishFetchCycle(controller)
      })
    return true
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
    options: { notWithinMs?: number; codexHostBackendOnly?: true } = {}
  ): boolean {
    if (provider === 'claude' && !this.isClaudeOAuthUsageEnabled()) {
      return false
    }
    if (options.codexHostBackendOnly && this.codexFetchTarget.runtime !== 'host') {
      return false
    }
    const current = this.state[provider]
    const limits =
      current === providerDisabledUsageSnapshot(provider)
        ? this.providerUsageGate.peekSuspendedReading(provider)
        : current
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
        ? this.fetchClaudeOnly({ allowDisabled: true })
        : this.fetchCodexOnly({
            allowDisabled: true,
            backendUsageOnly: options.codexHostBackendOnly
          })
    ).catch(() => {})
    return true
  }

  override evictInactiveCodexCache(accountId: string): void {
    this.chatCodexReadAt.delete(accountId)
    super.evictInactiveCodexCache(accountId)
  }
}
