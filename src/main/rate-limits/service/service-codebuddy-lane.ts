import {
  codebuddyCredentialWatchPaths,
  getCodebuddyAuthDir
} from '../providers/codebuddy/codebuddy-credentials'
import { readCredentialPathsFingerprint } from './credential-change-fingerprint'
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
  private codebuddyLaneIdleResolvers: (() => void)[] = []
  /** Fingerprint of the login the meter last rejected; automatic reads stay locked until the CLI file changes. */
  private codebuddyRejectedCredentialFingerprint: string | null = null

  // Kicked beside Antigravity's lane on every full fetch so a stale balance recovers without a poll.
  protected override fetchAll(options?: { force?: boolean; startedAt?: number }): Promise<void> {
    void this.fetchCodebuddyOnly({ force: options?.force ?? false }).catch(() => {})
    return super.fetchAll(options)
  }

  private async codebuddyCredentialFingerprint(): Promise<string> {
    return readCredentialPathsFingerprint(codebuddyCredentialWatchPaths(getCodebuddyAuthDir()))
  }

  protected async fetchCodebuddyOnly(options?: { force?: boolean }): Promise<void> {
    const force = options?.force === true
    if (!force && this.isWithinRefetchLimit(this.codebuddyLaneStartedAt)) {
      return
    }
    // Re-sending a token the meter already rejected would repeat the 401 on every poll;
    // only a changed CLI login file (fresh `codebuddy` sign-in) unlocks automatic reads.
    if (!force && this.codebuddyRejectedCredentialFingerprint !== null) {
      const fingerprint = await this.codebuddyCredentialFingerprint()
      if (fingerprint === this.codebuddyRejectedCredentialFingerprint) {
        return
      }
      this.codebuddyRejectedCredentialFingerprint = null
    }
    if (this.codebuddyLaneRunning) {
      if (force) {
        this.codebuddyLaneQueued = true
        // A forced refresh must return the reading it caused, not the stale snapshot.
        await this.waitForCodebuddyLaneIdle()
      }
      return
    }
    this.codebuddyLaneRunning = true
    try {
      let nextForce: boolean | null = force
      while (nextForce !== null && !this.publicationStopped) {
        await this.runFetchCodebuddyOnlyCycle({ force: nextForce })
        nextForce = this.codebuddyLaneQueued
        this.codebuddyLaneQueued = null
      }
    } finally {
      this.codebuddyLaneRunning = false
      this.codebuddyLaneQueued = null
      const waiters = this.codebuddyLaneIdleResolvers
      this.codebuddyLaneIdleResolvers = []
      for (const resolve of waiters) {
        resolve()
      }
    }
  }

  private waitForCodebuddyLaneIdle(): Promise<void> {
    if (!this.codebuddyLaneRunning) {
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      this.codebuddyLaneIdleResolvers.push(resolve)
    })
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
    // Only real attempts consume the refetch window; gate-skipped cycles must not throttle re-enabling.
    this.codebuddyLaneStartedAt = Date.now()
    this.trackActiveFailureStreak('codebuddy', codebuddy)
    this.codebuddyRejectedCredentialFingerprint =
      codebuddy.usageMetadata?.failureKind === 'stale-token'
        ? await this.codebuddyCredentialFingerprint()
        : null
    this.updateState({
      ...this.state,
      codebuddy: this.applyStalePolicy(codebuddy, previous)
    })
  }
}
