import { localAccountRuntimeTargetKey } from '../../../shared/agent-accounts/local-account-runtime'
import { AntigravityDisplayNameTracker } from '../../../shared/agent-usage/rate-limits/antigravity-account-usage-name'
import type {
  AntigravityAccountUsage,
  ProviderRateLimits,
  RateLimitRuntimeTarget,
  RateLimitState
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  antigravityTargetMatchesFetchTarget,
  type AntigravityIsolatedProbeAccount,
  type AntigravityUsageLoginToken
} from '../../antigravity/native-account-usage-reading'
import type { AntigravityAccountUsageRecorder } from '../providers/antigravity/antigravity-account-usage'
import * as readingFetch from './antigravity-reading-fetch'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import { RateLimitServiceFetchPolicy } from './service-fetch-policy'
import { hasKnownProvenanceChange } from './service-result-policy'

type AntigravityAccountRead = {
  target: RateLimitRuntimeTarget
  login: AntigravityUsageLoginToken | null
  isolatedProbeAccount?: AntigravityIsolatedProbeAccount | null
}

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

  private publishReconciledAccounts(
    accounts: AntigravityAccountUsage[],
    targetKey: string,
    nameGeneration: number,
    push = true
  ): void {
    const next = this.displayNames.reconcile(accounts, targetKey, nameGeneration)
    const changed = push && !readingFetch.sameAntigravityAccountList(this.antigravityAccounts, next)
    if (!push || changed) {
      this.antigravityAccounts = next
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

  /** Clears stale active bars synchronously, seeds outgoing cache, and triggers a fresh read. */
  async refreshForAntigravityAccountChange(
    changedTarget?: { runtime: 'host' | 'wsl'; wslDistro?: string | null },
    options?: { outgoingAccountId?: string | null; awaitFetch?: boolean }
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
    const enabledAtStart = this.isProviderUsageEnabled('antigravity')
    this.updateState({
      ...this.state,
      antigravity: enabledAtStart
        ? this.withFetchingStatus(null, 'antigravity')
        : providerDisabledUsageSnapshot('antigravity')
    })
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
      return this.getState()
    }
    const fetchPromise = this.fetchAntigravityOnly({ force: true })
    if (options?.awaitFetch) {
      await fetchPromise
    } else {
      void fetchPromise.catch(() => {})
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
      isolatedAccount: accountRead?.isolatedProbeAccount ?? null,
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

  private isCurrentAntigravityFetch(generation: number, targetKey: string): boolean {
    return (
      generation === this.antigravityFetchGeneration &&
      localAccountRuntimeTargetKey(this.antigravityFetchTarget) === targetKey
    )
  }

  protected async beginAntigravityAccountRead(
    target: RateLimitRuntimeTarget,
    generation: number
  ): Promise<AntigravityAccountRead | null> {
    const recorder = this.antigravityAccountUsageRecorder
    if (!recorder) {
      return null
    }
    const targetKey = localAccountRuntimeTargetKey(target)
    const nameGeneration = this.displayNames.capture()
    try {
      const snapshot = await recorder.readSnapshot(target)
      if (!this.isCurrentAntigravityFetch(generation, targetKey)) {
        return null
      }
      this.publishReconciledAccounts(snapshot.accounts, targetKey, nameGeneration, false)
      return {
        target,
        login: snapshot.login,
        isolatedProbeAccount: snapshot.isolatedProbeAccount ?? null
      }
    } catch {
      return null
    }
  }

  protected async attributeAntigravityReading(
    read: AntigravityAccountRead | null,
    generation: number,
    limits: ProviderRateLimits
  ): Promise<ProviderRateLimits | null> {
    const recorder = this.antigravityAccountUsageRecorder
    if (!read?.login || !recorder) {
      return limits
    }
    const login = read.login
    const nameGeneration = this.displayNames.capture()
    const finish = await readingFetch.finishAntigravityAccountAttribution(() =>
      recorder.finish(read.target, login, limits, undefined, read.isolatedProbeAccount ?? null)
    )
    const targetKey = localAccountRuntimeTargetKey(read.target)
    if (!this.isCurrentAntigravityFetch(generation, targetKey)) {
      return null
    }
    if (finish) {
      this.publishReconciledAccounts(finish.accounts, targetKey, nameGeneration, false)
    }
    const resolved = readingFetch.resolveAttributedAntigravityReading(limits, read.target, finish)
    if (resolved.kind === 'switched') {
      // Login changed mid-fetch; drop the stale reading and queue a fresh read for the new login.
      this.antigravityFetchGeneration += 1
      this.updateState({ ...this.state, antigravity: null })
      if (this.isProviderUsageEnabled('antigravity')) {
        this.antigravityFetchQueued = { force: true }
      }
      return null
    }
    return resolved.limits
  }
}
