import { localAccountRuntimeTargetKey } from '../../../shared/agent-accounts/local-account-runtime'
import { AntigravityDisplayNameTracker } from '../../../shared/agent-usage/rate-limits/antigravity-account-usage-name'
import type {
  AntigravityAccountUsage,
  ProviderRateLimits,
  RateLimitRuntimeTarget,
  RateLimitState
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { antigravityTargetMatchesFetchTarget } from '../../antigravity/native-account-usage-reading'
import type { AntigravityAccountUsageRecorder } from '../providers/antigravity/antigravity-account-usage'
import * as readingFetch from './antigravity-reading-fetch'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import { RateLimitServiceFetchPolicy } from './service-fetch-policy'
import { hasKnownProvenanceChange } from './service-result-policy'

const withOrigin = readingFetch.runWithAntigravityOriginProbeMode
type Origin = readingFetch.AntigravityUsageRefreshOrigin
type AntigravityTargetFilter = { runtime: 'host' | 'wsl'; wslDistro?: string | null }

export abstract class RateLimitServiceAntigravityAccounts extends RateLimitServiceFetchPolicy {
  private readonly displayNames = new AntigravityDisplayNameTracker()

  protected abstract fetchAntigravityOnly(
    options?: readingFetch.AntigravityFetchOptions
  ): Promise<void>

  setAntigravityAccountUsageRecorder(recorder: AntigravityAccountUsageRecorder | null): void {
    this.antigravityAccountUsageRecorder = recorder
    if (recorder) {
      void this.syncAntigravityAccountsSnapshot().catch(() => {})
    }
  }

  private pendingAntigravitySnapshot(enabled = this.isProviderUsageEnabled('antigravity')) {
    return enabled
      ? readingFetch.withSwitchProvenance(
          this.withFetchingStatus(null, 'antigravity'),
          this.state.antigravity
        )
      : providerDisabledUsageSnapshot('antigravity')
  }

  protected publishReconciledAccounts(
    accounts: AntigravityAccountUsage[],
    targetKey: string,
    nameGeneration = this.displayNames.capture(),
    readGeneration?: number
  ): void {
    const push = readGeneration === undefined
    const next = this.displayNames.reconcile(accounts, targetKey, nameGeneration)
    const changed = push && !readingFetch.sameAntigravityAccountList(this.antigravityAccounts, next)
    if (!push || changed) {
      this.antigravityAccounts = next
      this.recordAntigravityReadings(next, readGeneration)
    }
    if (changed) {
      this.pushToRenderer()
    }
  }

  /** Refreshes `antigravityAccounts` from the vault without prompting or forcing a CLI poll. */
  async syncAntigravityAccountsSnapshot(
    changedTarget?: AntigravityTargetFilter,
    options?: { refreshIfActiveChanged?: boolean; origin?: Origin }
  ): Promise<void> {
    const recorder = this.antigravityAccountUsageRecorder
    const target = this.antigravityFetchTarget
    if (
      !recorder ||
      (changedTarget && !antigravityTargetMatchesFetchTarget(target, changedTarget))
    ) {
      return
    }
    const targetKey = localAccountRuntimeTargetKey(target)
    const snapshotGeneration = this.antigravitySnapshotGeneration
    const nameGeneration = this.displayNames.capture()
    const previousActiveId =
      this.state.antigravity?.usageMetadata?.account?.id ??
      this.antigravityAccounts.find((account) => account.active)?.accountId ??
      null
    try {
      const snapshot = await withOrigin(options?.origin, target, () =>
        recorder.readSnapshot(target)
      )
      if (
        snapshotGeneration !== this.antigravitySnapshotGeneration ||
        localAccountRuntimeTargetKey(this.antigravityFetchTarget) !== targetKey
      ) {
        return
      }
      if (
        options?.refreshIfActiveChanged &&
        previousActiveId &&
        snapshot.login?.accountId &&
        snapshot.login.accountId !== previousActiveId
      ) {
        await this.refreshForAntigravityAccountChange(target, {
          outgoingAccountId: previousActiveId,
          origin: options.origin
        })
      } else {
        this.publishReconciledAccounts(snapshot.accounts, targetKey, nameGeneration)
      }
    } catch {
      // Keep the last snapshot when a vault or stopped WSL target cannot be read quietly.
    }
  }

  /** Updates one account's cached display name in place without probing native credentials. */
  updateAntigravityAccountDisplayName(
    changedTarget: AntigravityTargetFilter,
    accountId: string,
    displayName: string | null
  ): void {
    if (!antigravityTargetMatchesFetchTarget(this.antigravityFetchTarget, changedTarget)) {
      return
    }
    const next = this.displayNames.apply(
      this.antigravityAccounts,
      localAccountRuntimeTargetKey(this.antigravityFetchTarget),
      accountId,
      displayName
    )
    if (next !== this.antigravityAccounts) {
      this.antigravityAccounts = next
      this.pushToRenderer()
    }
  }

  /** Clears stale active bars synchronously, seeds outgoing cache, and optionally triggers a fresh read. */
  async refreshForAntigravityAccountChange(
    changedTarget?: AntigravityTargetFilter,
    options?: readingFetch.AntigravitySwitchOptions
  ): Promise<RateLimitState> {
    const target = this.antigravityFetchTarget
    if (changedTarget && !antigravityTargetMatchesFetchTarget(target, changedTarget)) {
      return this.getState()
    }
    const targetKey = localAccountRuntimeTargetKey(target)
    const recorder = this.antigravityAccountUsageRecorder
    const previous = this.state.antigravity
    const outgoingId =
      options?.outgoingAccountId !== undefined
        ? options.outgoingAccountId
        : (previous?.usageMetadata?.account?.id ?? null)
    // Clear outgoing active usage synchronously before awaiting cache I/O so old meters never show under the new account.
    this.abortAntigravityUsageFetch()
    const generation = (this.antigravityFetchGeneration += 1)
    const snapshotGeneration = (this.antigravitySnapshotGeneration += 1)
    this.activeFailureStreakByProvider.antigravity = 0
    this.providerUsageGate.clearSuspendedReading('antigravity')
    const enabled = this.isProviderUsageEnabled('antigravity')
    const nextAgy = enabled && options?.skipFetch ? null : this.pendingAntigravitySnapshot(enabled)
    this.updateState({ ...this.state, antigravity: nextAgy })
    const stillOwnsTarget = (): boolean =>
      snapshotGeneration === this.antigravitySnapshotGeneration &&
      this.ownsTarget(generation, targetKey)
    if (recorder) {
      const nameGen = this.displayNames.capture()
      const opts = { recorder, target, outgoingId, previous, stillOwnsTarget }
      const switched = await withOrigin(options?.origin, target, () =>
        readingFetch.seedAndReadAntigravitySwitchSnapshot(opts)
      )
      if (!stillOwnsTarget()) {
        return this.getState()
      }
      if (switched) {
        this.publishReconciledAccounts(switched, targetKey, nameGen)
      }
    }
    if (!this.isProviderUsageEnabled('antigravity')) {
      this.updateState({ ...this.state, antigravity: providerDisabledUsageSnapshot('antigravity') })
    } else if (!options?.skipFetch) {
      const p = this.fetchAntigravityOnly({ force: true, origin: options?.origin })
      if (options?.awaitFetch) {
        await p
      } else {
        void p.catch(() => {})
      }
    }
    return this.getState()
  }

  protected async runAntigravityUsageFetchCycle(
    signal: AbortSignal,
    options?: readingFetch.AntigravityFetchOptions
  ): Promise<void> {
    if (signal.aborted) {
      return
    }
    const allowDisabled = options?.allowDisabled === true
    if (!allowDisabled && !this.isProviderUsageEnabled('antigravity')) {
      const disabled = providerDisabledUsageSnapshot('antigravity')
      if (this.state.antigravity !== disabled) {
        this.updateState({ ...this.state, antigravity: disabled })
      }
      return
    }
    const antigravitySignal = allowDisabled
      ? signal
      : AbortSignal.any([signal, this.providerUsageAbortSignal('antigravity')])
    if (!options?.force && this.shouldSkipAutomatedFetch('antigravity', this.state.antigravity)) {
      return
    }
    const generation = this.antigravityFetchGeneration
    const target = this.antigravityFetchTarget
    const targetKey = localAccountRuntimeTargetKey(target)
    const previousAntigravity = this.state.antigravity
    const isStillValid = (): boolean =>
      !antigravitySignal.aborted &&
      (allowDisabled || this.isProviderUsageEnabled('antigravity')) &&
      this.ownsTarget(generation, targetKey)
    this.antigravityFetchStartedAt = Date.now()
    const read = await this.beginAntigravityAccountRead(target, antigravitySignal, isStillValid)
    if (!isStillValid()) {
      return
    }
    this.updateState({
      ...this.state,
      antigravity: this.withFetchingStatus(previousAntigravity, 'antigravity')
    })
    const raw = await readingFetch.fetchAntigravityReadingForTarget({
      signal: antigravitySignal,
      beforeHostUsage: readingFetch.beforeHostUsage(read),
      target,
      targetKey,
      networkProxySettings: this.networkProxySettingsResolver?.(),
      isStillValid,
      origin: options?.origin
    })
    if (!raw || !isStillValid()) {
      return
    }
    const antigravity = await this.attributeAntigravityReading(read, raw, options)
    if (!antigravity || !isStillValid()) {
      return
    }
    this.trackActiveFailureStreak('antigravity', antigravity)
    this.updateState({
      ...this.state,
      antigravity: hasKnownProvenanceChange(previousAntigravity, antigravity)
        ? antigravity
        : this.applyStalePolicy(antigravity, previousAntigravity)
    })
  }

  private ownsTarget(generation: number, key: string): boolean {
    return (
      generation === this.antigravityFetchGeneration &&
      localAccountRuntimeTargetKey(this.antigravityFetchTarget) === key
    )
  }

  protected async beginAntigravityAccountRead(
    target: RateLimitRuntimeTarget,
    signal: AbortSignal,
    isStillValid: () => boolean
  ): Promise<readingFetch.AntigravityAccountRead | null> {
    const recorder = this.antigravityAccountUsageRecorder
    if (!recorder) {
      return null
    }
    const targetKey = localAccountRuntimeTargetKey(target)
    const nameGeneration = this.displayNames.capture()
    const snapshotGen = this.antigravitySnapshotGeneration
    try {
      const { accounts, login, readDirect } = await recorder.readSnapshot(target, signal)
      if (!isStillValid()) {
        return null
      }
      this.publishReconciledAccounts(accounts, targetKey, nameGeneration, snapshotGen)
      return { target, targetKey, signal, isStillValid, login, readDirect, recorder, snapshotGen }
    } catch {
      return null
    }
  }

  protected async attributeAntigravityReading(
    read: readingFetch.AntigravityAccountRead | null,
    limits: ProviderRateLimits,
    options?: readingFetch.AntigravityFetchOptions
  ): Promise<ProviderRateLimits | null> {
    // A re-read that can't verify its login must not publish the quota its first attempt dropped.
    const unverified = options?.switchRetry && limits.status === 'ok' ? null : limits
    if (!read?.login) {
      return unverified
    }
    const { signal, isStillValid, targetKey, snapshotGen } = read
    const nameGeneration = this.displayNames.capture()
    let finish
    try {
      finish = await read.recorder.finish(read.target, read.login, limits, signal)
    } catch {
      return isStillValid() ? unverified : null
    }
    if (!isStillValid() || !finish) {
      return isStillValid() ? unverified : null
    }
    if (finish.accounts) {
      this.publishReconciledAccounts(finish.accounts, targetKey, nameGeneration, snapshotGen)
    }
    if (finish.switched) {
      // Drop the unverified reading and queue one re-read; only a confirmed switch (roster) moves the generation.
      this.antigravityFetchGeneration += finish.accounts ? 1 : 0
      this.antigravitySwitchesSeen += 1
      const enabled = this.isProviderUsageEnabled('antigravity')
      this.updateState({ ...this.state, antigravity: this.pendingAntigravitySnapshot(enabled) })
      if (enabled && !options?.switchRetry) {
        this.antigravityFetchQueued = readingFetch.mergeAntigravityQueuedFetch(
          this.antigravityFetchQueued,
          { force: true, origin: options?.origin, switchRetry: true }
        )
      }
      return null
    }
    return finish.account
      ? readingFetch.stampAttributedAntigravityReading(limits, read.target, finish.account)
      : limits
  }
}
