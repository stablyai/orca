import {
  settleSiblingProviderResult,
  type SettledProviderResult
} from './service-sibling-provider-result'
import { RateLimitServiceFetchQueue } from './service-fetch-queue'

/**
 * CodeBuddy runs on its own lane, the way Antigravity's slow CLI probe does: a bounded meter
 * request must never serialize or drop the shared queue's full cycle, and focus-event kicks
 * coalesce through MIN_REFETCH_MS instead of re-reading the credential file every time.
 */
export abstract class RateLimitServiceCodebuddyLane extends RateLimitServiceFetchQueue {
  private codebuddyLaneStartedAt = 0
  private codebuddyLaneRunning = false
  private codebuddyLaneQueued: boolean | null = null

  // Kicked beside Antigravity's lane on every full fetch so a stale balance recovers without a poll.
  protected override fetchAll(options?: { force?: boolean; startedAt?: number }): Promise<void> {
    void this.fetchCodebuddyOnly({ force: options?.force ?? false }).catch(() => {})
    return super.fetchAll(options)
  }

  protected async fetchCodebuddyOnly(options?: { force?: boolean }): Promise<void> {
    if (!options?.force && this.isWithinRefetchLimit(this.codebuddyLaneStartedAt)) {
      return
    }
    if (this.codebuddyLaneRunning) {
      if (options?.force) {
        this.codebuddyLaneQueued = true
      }
      return
    }
    this.codebuddyLaneRunning = true
    try {
      let force: boolean | null = options?.force === true
      while (force !== null && !this.publicationStopped) {
        this.codebuddyLaneStartedAt = Date.now()
        await this.runFetchCodebuddyOnlyCycle({ force })
        force = this.codebuddyLaneQueued
        this.codebuddyLaneQueued = null
      }
    } finally {
      this.codebuddyLaneRunning = false
      this.codebuddyLaneQueued = null
    }
  }

  // A forced refresh re-reads the CLI's own login file even when the status item is hidden;
  // unforced reads abort with the provider gate so a mid-flight hide cancels the request.
  protected async runFetchCodebuddyOnlyCycle(options?: { force?: boolean }): Promise<void> {
    const force = options?.force === true
    if (!force && !this.isProviderUsageEnabled('codebuddy')) {
      return
    }
    const gateSignal = this.providerUsageAbortSignal('codebuddy')
    const fetchSignal = force ? new AbortController().signal : gateSignal
    const previous = this.state.codebuddy
    this.updateState({
      ...this.state,
      codebuddy: this.withFetchingStatus(previous, 'codebuddy')
    })
    const settled: SettledProviderResult = await this.fetchCodebuddyWithCredentialWatch(
      fetchSignal
    ).then(
      (value) => ({ status: 'fulfilled' as const, value }),
      (reason) => ({ status: 'rejected' as const, reason })
    )
    if (gateSignal.aborted && !force) {
      return
    }
    const codebuddy = settleSiblingProviderResult('codebuddy', settled)
    this.trackActiveFailureStreak('codebuddy', codebuddy)
    this.updateState({
      ...this.state,
      codebuddy: this.applyStalePolicy(codebuddy, previous)
    })
  }
}
