import { readCodebuddyCredentialDigest } from '../providers/codebuddy/codebuddy-credentials'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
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
  /** Each queued round keeps its own authorization: a queued round never inherits the initiator's. */
  private codebuddyLaneQueued: { force: boolean; allowDisabled: boolean } | null = null
  private codebuddyLaneIdleResolvers: (() => void)[] = []
  private codebuddyCycleAbortController = new AbortController()
  private codebuddyLaneStopped = false
  /**
   * Digest of the credential version the meter last rejected. Automatic reads stay locked to
   * the version the request actually used: the reading carries its own digest, so a CLI login
   * written mid-request never gets locked, and any other credential version unlocks.
   */
  private codebuddyRejectedCredentialFingerprint: string | null = null

  private codebuddyLaneKick: Promise<void> | null = null

  // Kicked beside Antigravity's lane on every full fetch so a stale balance recovers without a poll.
  protected override fetchAll(options?: { force?: boolean; startedAt?: number }): Promise<void> {
    this.codebuddyLaneKick = this.fetchCodebuddyOnly({ force: options?.force ?? false }).catch(
      () => {}
    )
    return super.fetchAll(options)
  }

  /** Resolves when the most recent lane kick has settled (skip or applied) — an awaitable barrier. */
  whenCodebuddyLaneSettles(): Promise<void> {
    return this.codebuddyLaneKick ?? Promise.resolve()
  }

  /** Stop-path cancellation: in-flight reads abort and waiters resolve with the current snapshot. */
  protected abortCodebuddyUsageFetch(): void {
    this.codebuddyLaneStopped = true
    this.codebuddyCycleAbortController.abort()
    this.codebuddyCycleAbortController = new AbortController()
    this.codebuddyLaneQueued = null
    const waiters = this.codebuddyLaneIdleResolvers
    this.codebuddyLaneIdleResolvers = []
    for (const resolve of waiters) {
      resolve()
    }
  }

  protected async fetchCodebuddyOnly(options?: {
    force?: boolean
    /** User-initiated refreshes only: re-read even a credential the meter rejected. */
    ignoreRejectionLock?: boolean
    /** User-initiated refreshes only: read even while the provider is disabled. */
    allowDisabled?: boolean
  }): Promise<void> {
    const force = options?.force === true
    const allowDisabled = options?.allowDisabled === true
    if (this.codebuddyLaneStopped) {
      return
    }
    if (!force && this.isWithinRefetchLimit(this.codebuddyLaneStartedAt)) {
      return
    }
    // Re-sending a token the meter already rejected would repeat the 401 on every poll.
    // Only a changed credential file (a fresh `codebuddy` sign-in) unlocks automatic reads;
    // directory-watcher "forces" count as automatic — they must compare digests like one.
    if (!options?.ignoreRejectionLock && this.codebuddyRejectedCredentialFingerprint !== null) {
      const digest = await readCodebuddyCredentialDigest()
      // The stat await can outlive a stop; re-check before acting on the comparison.
      if (this.codebuddyLaneStopped) {
        return
      }
      if (digest === this.codebuddyRejectedCredentialFingerprint) {
        return
      }
      this.codebuddyRejectedCredentialFingerprint = null
    }
    if (this.codebuddyLaneRunning) {
      if (force) {
        // The queuer keeps its own authorization; the running round's never leaks into it.
        this.codebuddyLaneQueued = { force: true, allowDisabled }
        // A forced refresh must return the reading it caused, not the stale snapshot;
        // a stop during the wait resolves with whatever the last applied reading is.
        await this.waitForCodebuddyLaneIdle()
      }
      return
    }
    this.codebuddyLaneRunning = true
    try {
      let next: { force: boolean; allowDisabled: boolean } | null = { force, allowDisabled }
      while (next !== null && !this.publicationStopped) {
        await this.runFetchCodebuddyOnlyCycle(next)
        next = this.codebuddyLaneQueued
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

  /** The status-bar refresh button: re-read even a rejected lock or a disabled provider. */
  protected fetchCodebuddyForUser(): Promise<void> {
    return this.fetchCodebuddyOnly({ force: true, ignoreRejectionLock: true, allowDisabled: true })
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
  // unforced reads abort with the provider gate, and a stop aborts any read in flight.
  protected async runFetchCodebuddyOnlyCycle(options?: {
    force?: boolean
    /** Explicit user authorization to read while the provider is disabled. */
    allowDisabled?: boolean
  }): Promise<void> {
    const force = options?.force === true
    const allowDisabled = options?.allowDisabled === true
    const enabledAtStart = this.isProviderUsageEnabled('codebuddy')
    if (!enabledAtStart && !(force && allowDisabled)) {
      return
    }
    const gateSignal = this.providerUsageAbortSignal('codebuddy')
    const stopSignal = this.codebuddyCycleAbortController.signal
    // An explicitly authorized read while disabled must not be cancelled by the provider
    // gate's own abort — the gate aborted when the provider was disabled, which is the
    // exact state the user's refresh asked to read through. Non-authorized reads keep
    // the gate so a mid-read disable still cancels and discards them.
    const fetchSignal = allowDisabled
      ? AbortSignal.any([stopSignal])
      : AbortSignal.any([stopSignal, gateSignal])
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
    // Stop cancellation is checked unconditionally first: stop (even after a disable→enable
    // flip) always discards.
    if (stopSignal.aborted || this.codebuddyLaneStopped || this.publicationStopped) {
      return
    }
    // A mid-read disable discards non-authorized reads: the gate aborted at that moment and an
    // aborted gate stays aborted, so a disable→enable flip cannot smuggle the result through.
    // Explicitly authorized (allowDisabled) reads publish by user request, disabled or not.
    if (!allowDisabled && gateSignal.aborted) {
      return
    }
    if (!allowDisabled && enabledAtStart && !this.isProviderUsageEnabled('codebuddy')) {
      return
    }
    const codebuddy = settleSiblingProviderResult('codebuddy', settled)
    // Only real attempts consume the refetch window; gate-skipped cycles must not throttle re-enabling.
    this.codebuddyLaneStartedAt = Date.now()
    this.trackActiveFailureStreak('codebuddy', codebuddy)
    // The reading names the credential version it used; lock that version, never a newer file.
    this.codebuddyRejectedCredentialFingerprint =
      codebuddy.usageMetadata?.failureKind === 'stale-token'
        ? (codebuddy.usageMetadata.credentialFingerprint ?? null)
        : null
    this.updateState({
      ...this.state,
      codebuddy: this.applyStalePolicy(codebuddy, previous)
    })
  }

  // Watching the CLI's auth file lets a fresh `codebuddy` login recover usage without waiting a poll.
  protected async fetchCodebuddyWithCredentialWatch(
    signal?: AbortSignal
  ): Promise<ProviderRateLimits> {
    const { getCodebuddyAuthDir } = await import('../providers/codebuddy/codebuddy-credentials')
    await this.watchHostCredential('codebuddy', 'host', getCodebuddyAuthDir(), signal)
    const { fetchCodebuddyRateLimits } = await import('../providers/codebuddy/codebuddy-fetcher')
    return fetchCodebuddyRateLimits({ signal })
  }
}
