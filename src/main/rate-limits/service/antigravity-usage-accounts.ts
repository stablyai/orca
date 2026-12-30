import {
  localAccountRuntimeTargetKey,
  type LocalAccountRuntimeTarget
} from '../../../shared/agent-accounts/local-account-runtime'
import { isUnattributedAntigravityReading } from '#shared/agent-usage/rate-limits/antigravity-unconfirmed-usage'
import { AntigravityDisplayNameTracker } from '../../../shared/agent-usage/rate-limits/antigravity-account-usage-name'
import type {
  AntigravityAccountUsage,
  ProviderRateLimits,
  RateLimitState
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { antigravityTargetMatchesFetchTarget } from '../../antigravity/accounts/native-account-usage-reading'
import type { AntigravityAccountUsageRecorder } from '../providers/antigravity/antigravity-account-usage'
import type { ActiveReadings } from './active-readings'
import type { AntigravityFetchLane } from './antigravity-fetch-lane'
import * as readingFetch from './antigravity-reading-fetch'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import type { FailureBackoff } from './failure-backoff'
import type { ProviderUsageGate } from './provider-usage-gate'
import { withFetchingStatus } from './service-result-policy'
import type { UsageReadingHistory } from './usage-reading-history'

const withOrigin = readingFetch.runWithAntigravityOriginProbeMode
type Origin = readingFetch.AntigravityUsageRefreshOrigin
type AntigravityTargetFilter = { runtime: 'host' | 'wsl'; wslDistro?: string | null }

/** The saved Antigravity accounts of the runtime being read, and switches between them. */
export class AntigravityUsageAccounts {
  target: LocalAccountRuntimeTarget = { runtime: 'host', wslDistro: null }
  /** Moves when the signed-in account changes; reads started before then no longer count. */
  generation = 0
  /** Moves when the saved list changes; an older list must not come back. */
  snapshotGeneration = 0
  list: AntigravityAccountUsage[] = []
  /** The computer's own login, last read while a saved account was in use. */
  cliLogin: ProviderRateLimits | null = null
  recorder: AntigravityAccountUsageRecorder | null = null
  private readonly displayNames = new AntigravityDisplayNameTracker()

  constructor(
    private readonly deps: {
      gate: ProviderUsageGate
      readings: ActiveReadings
      backoff: FailureBackoff
      history: UsageReadingHistory
      lane: AntigravityFetchLane
      abortFetch: () => void
      push: () => void
      getState: () => Promise<RateLimitState>
    }
  ) {}

  setRecorder(recorder: AntigravityAccountUsageRecorder | null): void {
    this.recorder = recorder
    if (recorder) {
      void this.sync().catch(() => {})
    }
  }

  setTarget(target: LocalAccountRuntimeTarget): void {
    const { abortFetch, backoff, gate, readings } = this.deps
    const changed =
      localAccountRuntimeTargetKey(this.target) !== localAccountRuntimeTargetKey(target)
    this.target = target
    if (!changed) {
      return
    }
    abortFetch()
    this.generation += 1
    this.snapshotGeneration += 1
    this.list = []
    backoff.streaks.antigravity = 0
    gate.clearSuspendedReading('antigravity')
    const nextAntigravity = gate.isEnabled('antigravity')
      ? null
      : providerDisabledUsageSnapshot('antigravity')
    if (readings.current.antigravity !== nextAntigravity) {
      readings.set('antigravity', nextAntigravity)
    } else {
      this.deps.push()
    }
    void this.sync().catch(() => {})
  }

  pendingReading(enabled = this.deps.gate.isEnabled('antigravity')) {
    return enabled
      ? readingFetch.withSwitchProvenance(
          withFetchingStatus(null, 'antigravity'),
          this.deps.readings.current.antigravity
        )
      : providerDisabledUsageSnapshot('antigravity')
  }

  /** Names saved while a list is being read are newer than the list; pass this to `publish`. */
  captureNames(): number {
    return this.displayNames.capture()
  }

  publish(
    accounts: AntigravityAccountUsage[],
    targetKey: string,
    nameGeneration = this.displayNames.capture(),
    readGeneration?: number
  ): void {
    if (readGeneration !== undefined && readGeneration !== this.snapshotGeneration) {
      return
    }
    const push = readGeneration === undefined
    const next = this.displayNames.reconcile(accounts, targetKey, nameGeneration)
    if (push && readingFetch.sameAntigravityAccountList(this.list, next)) {
      return
    }
    this.list = next
    const { readings } = this.deps
    if (next.length && isUnattributedAntigravityReading(readings.current.antigravity)) {
      readings.set('antigravity', null)
    }
    this.deps.history.recordAntigravity(next)
    if (push) {
      this.deps.push()
    }
  }

  publishCliLogin(limits: ProviderRateLimits): void {
    this.cliLogin = limits
    this.deps.push()
  }

  /** Refreshes the list from the vault without prompting or forcing a CLI poll. */
  async sync(
    changedTarget?: AntigravityTargetFilter,
    options?: { refreshIfActiveChanged?: boolean; origin?: Origin }
  ): Promise<void> {
    const recorder = this.recorder
    const target = this.target
    if (
      !recorder ||
      (changedTarget && !antigravityTargetMatchesFetchTarget(target, changedTarget))
    ) {
      return
    }
    const targetKey = localAccountRuntimeTargetKey(target)
    const snapshotGeneration = this.snapshotGeneration
    const nameGeneration = this.displayNames.capture()
    const previousActiveId =
      this.deps.readings.current.antigravity?.usageMetadata?.account?.id ??
      this.list.find((account) => account.active)?.accountId ??
      null
    try {
      const snapshot = await withOrigin(options?.origin, target, () =>
        recorder.readSnapshot(target)
      )
      if (
        snapshotGeneration !== this.snapshotGeneration ||
        localAccountRuntimeTargetKey(this.target) !== targetKey
      ) {
        return
      }
      if (
        options?.refreshIfActiveChanged &&
        previousActiveId &&
        snapshot.login?.accountId &&
        snapshot.login.accountId !== previousActiveId
      ) {
        await this.refreshForChange(target, {
          outgoingAccountId: previousActiveId,
          origin: options.origin
        })
      } else {
        this.publish(snapshot.accounts, targetKey, nameGeneration)
      }
    } catch {
      // Keep the last snapshot when a vault or stopped WSL target cannot be read quietly.
    }
  }

  /** Updates one account's cached display name in place without probing native credentials. */
  updateDisplayName(
    changedTarget: AntigravityTargetFilter,
    accountId: string,
    displayName: string | null
  ): void {
    if (!antigravityTargetMatchesFetchTarget(this.target, changedTarget)) {
      return
    }
    const next = this.displayNames.apply(
      this.list,
      localAccountRuntimeTargetKey(this.target),
      accountId,
      displayName
    )
    if (next !== this.list) {
      this.list = next
      this.deps.push()
    }
  }

  /** Clears stale active bars synchronously, seeds outgoing cache, and optionally triggers a fresh read. */
  async refreshForChange(
    changedTarget?: AntigravityTargetFilter,
    options?: readingFetch.AntigravitySwitchOptions
  ): Promise<RateLimitState> {
    const { getState, readings, abortFetch, backoff, gate, lane } = this.deps
    const target = this.target
    if (changedTarget && !antigravityTargetMatchesFetchTarget(target, changedTarget)) {
      return getState()
    }
    const targetKey = localAccountRuntimeTargetKey(target)
    const recorder = this.recorder
    const previous = readings.current.antigravity
    const outgoingId = readingFetch.outgoingAntigravityAccountId(options, previous)
    if (outgoingId === null && previous?.status === 'ok') {
      this.cliLogin = previous
    }
    // Clear outgoing active usage synchronously before awaiting cache I/O so old meters never show under the new account.
    abortFetch()
    const generation = (this.generation += 1)
    const snapshotGeneration = (this.snapshotGeneration += 1)
    backoff.streaks.antigravity = 0
    gate.clearSuspendedReading('antigravity')
    const enabled = gate.isEnabled('antigravity')
    const nextAgy = enabled && options?.skipFetch ? null : this.pendingReading(enabled)
    readings.set('antigravity', nextAgy)
    const stillOwnsTarget = (): boolean =>
      snapshotGeneration === this.snapshotGeneration && this.ownsTarget(generation, targetKey)
    if (recorder) {
      const nameGen = this.displayNames.capture()
      const opts = { recorder, target, outgoingId, previous, stillOwnsTarget }
      const switched = await withOrigin(options?.origin, target, () =>
        readingFetch.seedAndReadAntigravitySwitchSnapshot(opts)
      )
      if (!stillOwnsTarget()) {
        return getState()
      }
      if (switched) {
        this.publish(switched, targetKey, nameGen)
      }
    }
    if (!gate.isEnabled('antigravity')) {
      readings.set('antigravity', providerDisabledUsageSnapshot('antigravity'))
    } else if (!options?.skipFetch) {
      const p = lane.fetch({ force: true, origin: options?.origin })
      if (options?.awaitFetch) {
        await p
      } else {
        void p.catch(() => {})
      }
    }
    return getState()
  }

  ownsTarget(generation: number, key: string): boolean {
    return generation === this.generation && localAccountRuntimeTargetKey(this.target) === key
  }
}
