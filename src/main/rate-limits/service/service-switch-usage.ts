import { RateLimitServiceAccountRefresh } from './service-account-refresh'

export abstract class RateLimitServiceSwitchUsage extends RateLimitServiceAccountRefresh {
  private readonly switchUsageInFlight = new Set<'claude' | 'codex' | 'antigravity'>()

  async refreshSwitchUsage(
    provider: 'claude' | 'codex' | 'antigravity',
    ids: readonly string[],
    isCurrent: () => boolean,
    signal?: AbortSignal
  ): Promise<void> {
    const fetchTarget = () => this[`${provider}FetchTarget` as const]
    const target = fetchTarget()
    const current = () =>
      !this.publicationStopped && !signal?.aborted && isCurrent() && fetchTarget() === target
    if (target.runtime !== 'host' || this.switchUsageInFlight.has(provider) || !current()) {
      return
    }
    this.switchUsageInFlight.add(provider)
    try {
      if (provider === 'antigravity') {
        await this.fetchAntigravityOnly()
      } else {
        this.requestUsageReading(provider, { notWithinMs: 10_000 })
        const request = { ids, isCurrent: current, signal }
        await (provider === 'claude'
          ? this.fetchInactiveClaudeAccountsOnOpen(false, request)
          : this.fetchInactiveCodexAccountsOnOpen(request))
      }
    } finally {
      this.switchUsageInFlight.delete(provider)
    }
  }
}
