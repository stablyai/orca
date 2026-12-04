import { RateLimitServiceAccountRefresh } from './service-account-refresh'

export abstract class RateLimitServiceSwitchUsage extends RateLimitServiceAccountRefresh {
  private readonly switchUsageInFlight = new Set<'claude' | 'codex' | 'antigravity'>()

  async refreshSwitchUsage(
    provider: 'claude' | 'codex' | 'antigravity',
    ids: readonly string[],
    isCurrent: () => boolean
  ): Promise<void> {
    const target =
      provider === 'claude'
        ? this.claudeFetchTarget
        : provider === 'codex'
          ? this.codexFetchTarget
          : this.antigravityFetchTarget
    if (target.runtime !== 'host' || this.switchUsageInFlight.has(provider) || !isCurrent()) {
      return
    }
    this.switchUsageInFlight.add(provider)
    try {
      if (provider === 'antigravity') {
        await this.fetchAntigravityOnly()
      } else {
        this.requestUsageReading(provider, { notWithinMs: 10_000 })
        await (provider === 'claude'
          ? this.fetchInactiveClaudeAccountsOnOpen(false, { ids, isCurrent })
          : this.fetchInactiveCodexAccountsOnOpen({ ids, isCurrent }))
      }
    } finally {
      this.switchUsageInFlight.delete(provider)
    }
  }
}
