import { localAccountRuntimeTargetKey } from '../../../shared/agent-accounts/local-account-runtime'
import type {
  AntigravityAccountUsage,
  ProviderRateLimits,
  RateLimitRuntimeTarget,
  RateLimitState
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  antigravityTargetMatchesFetchTarget,
  type AntigravityUsageLoginToken
} from '../../antigravity/native-account-usage-reading'
import type { AntigravityAccountUsageRecorder } from '../providers/antigravity/antigravity-account-usage'
import { fetchAntigravityReadingForTarget } from './antigravity-reading-fetch'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import { RateLimitServiceFetchPolicy } from './service-fetch-policy'
import { hasKnownProvenanceChange } from './service-result-policy'

type AntigravityAccountRead = {
  target: RateLimitRuntimeTarget
  login: AntigravityUsageLoginToken | null
}

function sameAccountList(
  left: readonly AntigravityAccountUsage[],
  right: readonly AntigravityAccountUsage[]
): boolean {
  if (left.length !== right.length) {
    return false
  }
  return left.every((entry, index) => {
    const other = right[index]
    return (
      entry.accountId === other.accountId &&
      entry.email === other.email &&
      entry.active === other.active &&
      entry.selected === other.selected &&
      entry.rateLimits?.updatedAt === other.rateLimits?.updatedAt &&
      entry.rateLimits?.status === other.rateLimits?.status
    )
  })
}

export abstract class RateLimitServiceAntigravityAccounts extends RateLimitServiceFetchPolicy {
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

  /** Refreshes `antigravityAccounts` from the vault without prompting or forcing a CLI poll. */
  async syncAntigravityAccountsSnapshot(
    changedTarget?: {
      runtime: 'host' | 'wsl'
      wslDistro?: string | null
    },
    options?: { refreshIfActiveChanged?: boolean }
  ): Promise<void> {
    const recorder = this.antigravityAccountUsageRecorder
    if (!recorder) {
      return
    }
    const target = this.antigravityFetchTarget
    if (changedTarget && !antigravityTargetMatchesFetchTarget(target, changedTarget)) {
      return
    }
    const targetKey = localAccountRuntimeTargetKey(target)
    try {
      const previousActiveId =
        this.state.antigravity?.usageMetadata?.account?.id ??
        this.antigravityAccounts.find((account) => account.active)?.accountId ??
        null
      const snapshot = await recorder.readSnapshot(target)
      if (localAccountRuntimeTargetKey(this.antigravityFetchTarget) !== targetKey) {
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
      if (!sameAccountList(this.antigravityAccounts, snapshot.accounts)) {
        this.antigravityAccounts = snapshot.accounts
        this.pushToRenderer()
      }
    } catch {
      // Keep the last snapshot when a vault or stopped WSL target cannot be read quietly.
    }
  }

  /** Seeds the outgoing account's cache, clears stale active bars, and triggers a fresh read. */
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
    const outgoingId = options?.outgoingAccountId ?? previous?.usageMetadata?.account?.id ?? null
    const stampedId = previous?.usageMetadata?.account?.id
    if (
      recorder &&
      outgoingId &&
      previous?.status === 'ok' &&
      (!stampedId || stampedId === outgoingId)
    ) {
      try {
        await recorder.seedCachedUsage(target, outgoingId, previous)
      } catch {
        // Caching is best-effort; still clear and refresh for the new account.
      }
    }
    if (localAccountRuntimeTargetKey(this.antigravityFetchTarget) !== targetKey) {
      return this.getState()
    }
    this.abortAntigravityUsageFetch()
    this.antigravityFetchGeneration += 1
    this.activeFailureStreakByProvider.antigravity = 0
    this.providerUsageGate.clearSuspendedReading('antigravity')
    if (recorder) {
      try {
        const snapshot = await recorder.readSnapshot(target)
        if (localAccountRuntimeTargetKey(this.antigravityFetchTarget) === targetKey) {
          this.antigravityAccounts = snapshot.accounts
        }
      } catch {
        // Keep last list if quiet read fails.
      }
    }
    if (!this.isProviderUsageEnabled('antigravity')) {
      this.updateState({
        ...this.state,
        antigravity: providerDisabledUsageSnapshot('antigravity')
      })
      return this.getState()
    }
    // Clear outgoing active usage immediately so old numbers never show under the new account.
    this.updateState({
      ...this.state,
      antigravity: this.withFetchingStatus(null, 'antigravity')
    })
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
    const rawAntigravity = await fetchAntigravityReadingForTarget({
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
  ): Promise<AntigravityAccountRead | null> {
    const recorder = this.antigravityAccountUsageRecorder
    if (!recorder) {
      return null
    }
    const targetKey = localAccountRuntimeTargetKey(target)
    try {
      const snapshot = await recorder.readSnapshot(target)
      if (
        generation !== this.antigravityFetchGeneration ||
        localAccountRuntimeTargetKey(this.antigravityFetchTarget) !== targetKey
      ) {
        return null
      }
      this.antigravityAccounts = snapshot.accounts
      return { target, login: snapshot.login }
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
    let finish
    try {
      finish = await recorder.finish(read.target, read.login, limits)
    } catch {
      return limits
    }
    if (
      generation !== this.antigravityFetchGeneration ||
      localAccountRuntimeTargetKey(this.antigravityFetchTarget) !==
        localAccountRuntimeTargetKey(read.target)
    ) {
      return null
    }
    this.antigravityAccounts = finish.accounts
    if (finish.switched) {
      // Login changed mid-fetch; drop the reading so it cannot land on the wrong account.
      this.antigravityFetchGeneration += 1
      this.updateState({ ...this.state, antigravity: null })
      return null
    }
    if (!finish.account) {
      return limits
    }
    const baseProvenance =
      limits.usageMetadata?.authProvenance ?? localAccountRuntimeTargetKey(read.target)
    const authProvenance = finish.account.id
      ? `${baseProvenance}:account:${finish.account.id}`
      : finish.account.email
        ? `${baseProvenance}:email:${finish.account.email}`
        : baseProvenance
    return {
      ...limits,
      usageMetadata: {
        ...limits.usageMetadata,
        authProvenance,
        account: finish.account,
        ...(finish.account.id
          ? {
              readingAccount: {
                accountId: finish.account.id,
                runtime: read.target.runtime,
                wslDistro: read.target.wslDistro
              }
            }
          : {})
      }
    }
  }
}
