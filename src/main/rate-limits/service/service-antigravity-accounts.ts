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
  private antigravityRowReadSeq = 0
  private antigravityRowPublishedSeq = 0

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
    nameGen = this.displayNames.capture(),
    readGen?: number,
    readSeq?: number
  ): void {
    const staleSnap = readGen !== undefined && readGen !== this.antigravitySnapshotGeneration
    const staleRow = readSeq !== undefined && readSeq < this.antigravityRowPublishedSeq
    if (staleSnap || staleRow) {
      return
    }
    const push = readGen === undefined
    if (readSeq !== undefined || push) {
      this.antigravityRowPublishedSeq = readSeq ?? ++this.antigravityRowReadSeq
    }
    const next = this.displayNames.reconcile(accounts, targetKey, nameGen)
    if (push && readingFetch.sameAntigravityAccountList(this.antigravityAccounts, next)) {
      return
    }
    this.antigravityAccounts = next
    this.recordAntigravityReadings(next, readGen)
    if (push) {
      this.pushToRenderer()
    }
  }

  /** Refreshes `antigravityAccounts` from the vault without prompting or forcing a CLI poll. */
  async syncAntigravityAccountsSnapshot(
    changedTarget?: AntigravityTargetFilter,
    options?: { refreshIfActiveChanged?: boolean; origin?: Origin; accountListOnly?: boolean }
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
    const snapshotGen = this.antigravitySnapshotGeneration
    const readSeq = ++this.antigravityRowReadSeq
    const nameGen = this.displayNames.capture()
    const activeId = readingFetch.activeAntigravityAccountId
    const prevActive = activeId(this.state.antigravity, this.antigravityAccounts)
    try {
      const snap = await readingFetch.readAntigravitySyncSnapshot(recorder, target, options)
      const moved =
        snapshotGen !== this.antigravitySnapshotGeneration ||
        localAccountRuntimeTargetKey(this.antigravityFetchTarget) !== targetKey
      if (moved) {
        return
      }
      const nextActive = snap.login?.accountId
      const switched =
        options?.refreshIfActiveChanged && prevActive && nextActive && nextActive !== prevActive
      if (switched) {
        const opts = { outgoingAccountId: prevActive, origin: options.origin }
        await this.refreshForAntigravityAccountChange(target, opts)
      } else {
        this.publishReconciledAccounts(snap.accounts, targetKey, nameGen, undefined, readSeq)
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
    const key = localAccountRuntimeTargetKey(this.antigravityFetchTarget)
    const next = this.displayNames.apply(this.antigravityAccounts, key, accountId, displayName)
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
    const { origin, outgoingAccountId: outgoingId = previous?.usageMetadata?.account?.id ?? null } =
      options ?? {}
    // Clear outgoing active usage synchronously before awaiting cache I/O so old meters never show under the new account.
    this.abortAntigravityUsageFetch()
    const generation = (this.antigravityFetchGeneration += 1)
    const snapshotGeneration = (this.antigravitySnapshotGeneration += 1)
    const readSeq = ++this.antigravityRowReadSeq
    this.antigravityRowPublishedSeq = readSeq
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
      const switched = await withOrigin(origin, target, () =>
        readingFetch.seedAndReadAntigravitySwitchSnapshot(opts)
      )
      if (!stillOwnsTarget()) {
        return this.getState()
      }
      if (switched) {
        this.publishReconciledAccounts(switched, targetKey, nameGen, undefined, readSeq)
      }
    }
    if (!this.isProviderUsageEnabled('antigravity')) {
      this.updateState({ ...this.state, antigravity: providerDisabledUsageSnapshot('antigravity') })
    } else if (!options?.skipFetch) {
      const p = this.fetchAntigravityOnly({ force: true, origin })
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
    const { antigravityFetchGeneration: generation, antigravityFetchTarget: target } = this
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
      beforeUsage: readingFetch.beforeUsage(read),
      target,
      targetKey,
      networkProxySettings: this.networkProxySettingsResolver?.(),
      refreshProxy: Boolean(options?.force),
      explicitRefresh: options?.explicitRefresh,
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
    const nameGen = this.displayNames.capture()
    const snapshotGen = this.antigravitySnapshotGeneration
    const readSeq = ++this.antigravityRowReadSeq
    try {
      const snap = await recorder.readSnapshot(target, signal)
      if (!isStillValid()) {
        return null
      }
      this.publishReconciledAccounts(snap.accounts, targetKey, nameGen, snapshotGen, readSeq)
      return { ...snap, target, targetKey, signal, isStillValid, recorder, snapshotGen }
    } catch {
      return null
    }
  }

  protected async attributeAntigravityReading(
    read: readingFetch.AntigravityAccountRead | null,
    limits: ProviderRateLimits,
    options?: readingFetch.AntigravityFetchOptions
  ): Promise<ProviderRateLimits | null> {
    if (!read) {
      return limits
    }
    const { signal, isStillValid, targetKey, snapshotGen } = read
    const [nameGen, readSeq] = [this.displayNames.capture(), ++this.antigravityRowReadSeq]
    const finish = await readingFetch
      .finishAccountRead(read, read.target, limits, signal)
      .catch(() => null)
    if (!isStillValid() || !finish) {
      return isStillValid() ? limits : null
    }
    this.publishReconciledAccounts(finish.accounts, targetKey, nameGen, snapshotGen, readSeq)
    if (finish.switched) {
      // Login changed mid-fetch; drop the stale reading and queue one fresh read for the new login.
      this.antigravityFetchGeneration += 1
      const enabled = this.isProviderUsageEnabled('antigravity')
      this.updateState({ ...this.state, antigravity: this.pendingAntigravitySnapshot(enabled) })
      if (enabled && !options?.switchRetry) {
        const queued = { force: true, origin: options?.origin, switchRetry: true }
        this.antigravityFetchQueued = readingFetch.mergeAntigravityQueuedFetch(
          this.antigravityFetchQueued,
          queued
        )
      }
      return null
    }
    return finish.account
      ? readingFetch.stampAttributedAntigravityReading(limits, read.target, finish.account)
      : limits
  }
}
