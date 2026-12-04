import { RateLimitServiceAccountRefresh } from './service-account-refresh'

export abstract class RateLimitServiceSwitchUsage extends RateLimitServiceAccountRefresh {
  private readonly switchUsageInFlight = new Set<'claude' | 'codex' | 'antigravity'>()

  async refreshSwitchUsage(
    provider: 'claude' | 'codex' | 'antigravity',
    ids: readonly string[],
    isCurrent: () => boolean,
    signal?: AbortSignal
  ): Promise<void> {
    const fetchTarget = () =>
      provider === 'claude'
        ? this.claudeFetchTarget
        : provider === 'codex'
          ? this.codexFetchTarget
          : this.antigravityFetchTarget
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
        const readSelected = async () => {
          if (this.isFetching) {
            await this.waitForFetchIdle()
          }
          if (current() && this.requestUsageReading(provider, { notWithinMs: 10_000 })) {
            await this.waitForFetchIdle()
          }
        }
        const [active, backup] = await Promise.allSettled([
          readSelected(),
          provider === 'claude'
            ? this.fetchInactiveClaudeAccountsOnOpen(false, { ids, isCurrent: current, signal })
            : this.fetchInactiveCodexAccountsOnOpen({ ids, isCurrent: current, signal })
        ])
        for (const result of [active, backup]) {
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
