import { RateLimitServiceExplicitProviderCycles } from './service-explicit-provider-cycles'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import { MIN_REFETCH_MS } from './service-types'

export abstract class RateLimitServiceAntigravityFetchQueue extends RateLimitServiceExplicitProviderCycles {
  protected onFetchQueueSettled(): void {}

  protected async fetchAntigravityOnly({
    force = false,
    allowDisabled = false,
    explicit = false
  }: { force?: boolean; allowDisabled?: boolean; explicit?: boolean } = {}): Promise<void> {
    const blocked =
      !allowDisabled &&
      !this.providerUsageGate.isEnabled('antigravity', this.usageViewers > 0, explicit)
    if (blocked || (this.providerUsageGate.isPaused() && !explicit)) {
      const disabledSnapshot = providerDisabledUsageSnapshot('antigravity')
      if (this.state.antigravity !== disabledSnapshot) {
        this.updateState({ ...this.state, antigravity: disabledSnapshot })
      }
      return
    }
    if (this.isAntigravityFetching) {
      if (force) {
        this.antigravityFetchQueued = {
          force: true,
          allowDisabled: this.antigravityFetchQueued?.allowDisabled || allowDisabled,
          explicit: this.antigravityFetchQueued?.explicit || explicit
        }
        return this.waitForAntigravityFetchIdle()
      }
      if (this.antigravityInFlightAborted) {
        this.antigravityFetchQueued ??= { force: false }
      }
      return
    }
    return this.runAntigravityFetchQueue({ force, allowDisabled, explicit })
  }

  protected isWithinRefetchLimit(since: number): boolean {
    const elapsed = Date.now() - since
    return elapsed >= 0 && elapsed < MIN_REFETCH_MS
  }

  private async runAntigravityFetchQueue(first: {
    force: boolean
    allowDisabled?: boolean
    explicit?: boolean
  }): Promise<void> {
    this.isAntigravityFetching = true
    try {
      let next: typeof first | null = first
      while (next && !this.publicationStopped) {
        this.antigravityInFlightAborted = false
        const signal = this.antigravityUsageAbortController.signal
        if (!this.providerUsageGate.isPaused() || next.explicit) {
          await this.runFetchAntigravityOnlyCycle(signal, next)
        }
        if (this.publicationStopped) {
          break
        }
        next = this.antigravityFetchQueued
        this.antigravityFetchQueued = null
      }
    } finally {
      this.isAntigravityFetching = false
      this.antigravityInFlightAborted = false
      // A request queued after stop() or before a throw would otherwise strand its waiters.
      this.antigravityFetchQueued = null
      this.resolveAntigravityFetchIdleWaiters()
      this.onFetchQueueSettled()
    }
  }
}
