import { RateLimitServiceAccountRefresh } from './service-account-refresh'

export abstract class RateLimitServiceSwitchUsage extends RateLimitServiceAccountRefresh {
  private readonly switchUsageInFlight = new Set<'claude' | 'codex' | 'antigravity'>()

  /** When an automatic read of each provider was last admitted, and which account's reading
   *  source the service held then; it counts only for that account. */
  private readonly automaticReadingAt: Partial<
    Record<
      'claude' | 'codex',
      { at: number; source: { home: string; provenance: string } | undefined }
    >
  > = {}

  /** An automatic selected-account read that honors provider cooldown and failure backoff. */
  requestUsageReading(
    provider: 'claude' | 'codex',
    options: { notWithinMs?: number } = {}
  ): boolean {
    const read = this.beginUsageReading(provider, options)
    void read?.catch(() => {})
    return read !== undefined
  }

  private beginUsageReading(
    provider: 'claude' | 'codex',
    options: { notWithinMs?: number }
  ): Promise<void> | undefined {
    if (provider === 'claude' && !this.isClaudeOAuthUsageEnabled()) {
      return undefined
    }
    const limits = this.usageReading(provider)
    const now = Date.now()
    if (this.isFetching || this.isRetryAfterActive(limits)) {
      return undefined
    }
    if (limits?.status === 'error' && !this.failureRetryDue(provider, now)) {
      return undefined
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
        return undefined
      }
    }
    this.automaticReadingAt[provider] = { at: now, source: this.usageReadingAccounts[provider] }
    // Starts the failure clock as the poller's own retries do.
    this.lastActiveFailureRetryAtByProvider[provider] = now
    // Native-chat recovery can read the selected login even while its TUI is disabled.
    return provider === 'claude'
      ? this.fetchClaudeOnly({ allowDisabled: true })
      : this.fetchCodexOnly({ allowDisabled: true })
  }

  async refreshSwitchUsage(
    provider: 'claude' | 'codex' | 'antigravity',
    ids: readonly string[],
    isCurrent: () => boolean
  ): Promise<void> {
    const fetchTarget = () =>
      provider === 'claude'
        ? this.claudeFetchTarget
        : provider === 'codex'
          ? this.codexFetchTarget
          : this.antigravityFetchTarget
    const target = fetchTarget()
    const current = () => isCurrent() && fetchTarget() === target
    if (target.runtime !== 'host' || this.switchUsageInFlight.has(provider) || !current()) {
      return
    }
    this.switchUsageInFlight.add(provider)
    try {
      if (provider === 'antigravity') {
        await this.fetchAntigravityOnly()
      } else {
        const readSelected = async () => {
          if (this.isFetching) {
            await this.waitForFetchIdle()
          }
          if (current() && !this.publicationStopped) {
            await this.beginUsageReading(provider, { notWithinMs: 10_000 })
          }
        }
        const results = await Promise.allSettled([
          readSelected(),
          provider === 'claude'
            ? this.fetchInactiveClaudeAccountsOnOpen(false, { ids, isCurrent: current })
            : this.fetchInactiveCodexAccountsOnOpen({ ids, isCurrent: current })
        ])
        for (const result of results) {
          if (result.status === 'rejected') {
            throw result.reason
          }
        }
      }
    } finally {
      this.switchUsageInFlight.delete(provider)
    }
  }
}
