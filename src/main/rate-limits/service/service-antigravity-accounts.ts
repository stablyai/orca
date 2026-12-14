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

export abstract class RateLimitServiceAntigravityAccounts extends RateLimitServiceFetchPolicy {
  private readonly displayNames = new AntigravityDisplayNameTracker()

  protected abstract fetchAntigravityOnly(options?: {
    force?: boolean
    allowDisabled?: boolean
  }): Promise<void>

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
    changedTarget?: { runtime: 'host' | 'wsl'; wslDistro?: string | null },
    options?: { refreshIfActiveChanged?: boolean }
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
    try {
      const previousActiveId =
        this.state.antigravity?.usageMetadata?.account?.id ??
        this.antigravityAccounts.find((account) => account.active)?.accountId ??
        null
      const snapshot = await recorder.readSnapshot(target)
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
          outgoingAccountId: previousActiveId
        })
        return
      }
      this.publishReconciledAccounts(snapshot.accounts, targetKey, nameGeneration)
    } catch {
      // Keep the last snapshot when a vault or stopped WSL target cannot be read quietly.
    }
  }

  /** Updates one account's cached display name in place without probing native credentials. */
  updateAntigravityAccountDisplayName(
    changedTarget: { runtime: 'host' | 'wsl'; wslDistro?: string | null },
    accountId: string,
    displayName: string | null
  ): void {
    if (!antigravityTargetMatchesFetchTarget(this.antigravityFetchTarget, changedTarget)) {
      return
    }
    const targetKey = localAccountRuntimeTargetKey(this.antigravityFetchTarget)
    const next = this.displayNames.apply(
      this.antigravityAccounts,
      targetKey,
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
    changedTarget?: { runtime: 'host' | 'wsl'; wslDistro?: string | null },
    options?: { outgoingAccountId?: string | null; awaitFetch?: boolean; skipFetch?: boolean }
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
    this.antigravityFetchGeneration += 1
    this.antigravitySnapshotGeneration += 1
    const generation = this.antigravityFetchGeneration
    const snapshotGeneration = this.antigravitySnapshotGeneration
    this.activeFailureStreakByProvider.antigravity = 0
    this.providerUsageGate.clearSuspendedReading('antigravity')
    const enabled = this.isProviderUsageEnabled('antigravity')
    const nextAgy = options?.skipFetch
      ? enabled
        ? null
        : providerDisabledUsageSnapshot('antigravity')
      : this.pendingAntigravitySnapshot(enabled)
    this.updateState({ ...this.state, antigravity: nextAgy })
    const stillOwnsTarget = (): boolean =>
      generation === this.antigravityFetchGeneration &&
      snapshotGeneration === this.antigravitySnapshotGeneration &&
      localAccountRuntimeTargetKey(this.antigravityFetchTarget) === targetKey
    if (recorder) {
      const nameGen = this.displayNames.capture()
      const opts = { recorder, target, outgoingId, previous, stillOwnsTarget }
      const switched = await readingFetch.seedAndReadAntigravitySwitchSnapshot(opts)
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
      const p = this.fetchAntigravityOnly({ force: true })
      await (options?.awaitFetch ? p : p.catch(() => {}))
    }
    return this.getState()
  }

  protected async runAntigravityUsageFetchCycle(
    signal: AbortSignal,
    options?: { force?: boolean; allowDisabled?: boolean }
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
      generation === this.antigravityFetchGeneration &&
      localAccountRuntimeTargetKey(this.antigravityFetchTarget) === targetKey
    this.antigravityFetchStartedAt = Date.now()
    const accountRead = await this.beginAntigravityAccountRead(target, generation)
    if (!isStillValid()) {
      return
    }
    this.updateState({
      ...this.state,
      antigravity: this.withFetchingStatus(previousAntigravity, 'antigravity')
    })
    const rawAntigravity = await readingFetch.fetchAntigravityReadingForTarget({
      signal: antigravitySignal,
      target,
      targetKey,
      networkProxySettings: this.networkProxySettingsResolver?.(),
      isStillValid
    })
    if (!rawAntigravity || !isStillValid()) {
      return
    }
    const antigravity = await this.attributeAntigravityReading(
      accountRead,
      generation,
      rawAntigravity
    )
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

  protected async beginAntigravityAccountRead(
    target: RateLimitRuntimeTarget,
    generation: number
  ): Promise<readingFetch.AntigravityAccountRead | null> {
    const recorder = this.antigravityAccountUsageRecorder
    if (!recorder) {
      return null
    }
    const targetKey = localAccountRuntimeTargetKey(target)
    const nameGeneration = this.displayNames.capture()
    const snapshotGen = this.antigravitySnapshotGeneration
    try {
      const snapshot = await recorder.readSnapshot(target)
      if (
        generation !== this.antigravityFetchGeneration ||
        localAccountRuntimeTargetKey(this.antigravityFetchTarget) !== targetKey
      ) {
        return null
      }
      this.publishReconciledAccounts(snapshot.accounts, targetKey, nameGeneration, snapshotGen)
      return { target, login: snapshot.login, snapshotGen }
    } catch {
      return null
    }
  }

  protected async attributeAntigravityReading(
    read: readingFetch.AntigravityAccountRead | null,
    generation: number,
    limits: ProviderRateLimits
  ): Promise<ProviderRateLimits | null> {
    const recorder = this.antigravityAccountUsageRecorder
    if (!read?.login || !recorder) {
      return limits
    }
    const nameGeneration = this.displayNames.capture()
    let finish
    try {
      finish = await recorder.finish(read.target, read.login, limits)
    } catch {
      return limits
    }
    const targetKey = localAccountRuntimeTargetKey(read.target)
    if (
      generation !== this.antigravityFetchGeneration ||
      localAccountRuntimeTargetKey(this.antigravityFetchTarget) !== targetKey
    ) {
      return null
    }
    if (!finish) {
      return limits
    }
    this.publishReconciledAccounts(finish.accounts, targetKey, nameGeneration, read.snapshotGen)
    if (finish.switched) {
      // Login changed mid-fetch; drop the stale reading and queue a fresh read for the new login.
      this.antigravityFetchGeneration += 1
      const enabled = this.isProviderUsageEnabled('antigravity')
      this.updateState({ ...this.state, antigravity: this.pendingAntigravitySnapshot(enabled) })
      if (enabled) {
        this.antigravityFetchQueued = { force: true }
      }
      return null
    }
    if (!finish.account) {
      return limits
    }
    return readingFetch.stampAttributedAntigravityReading(limits, read.target, finish.account)
  }
}
