import type { UsageHistoryRecorder } from '../usage-history/usage-history-recorder'
import type {
  AntigravityAccountUsage,
  ProviderRateLimits
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  createEmptyUsageReadingsSnapshot,
  LOCAL_USAGE_READINGS_HOST_ID,
  type UsageReadingsSnapshot
} from '../../../shared/agent-usage/rate-limits/usage-readings-types'
import type { UsageReadingsStore } from '../readings/usage-readings-store'
import type { InternalRateLimitState } from './service-types'
import { RateLimitServiceState } from './service-state'

export abstract class RateLimitServiceReadings extends RateLimitServiceState {
  protected readingsStore: UsageReadingsStore | null = null

  setReadingsStore(store: UsageReadingsStore | null): void {
    this.readingsStore = store
  }

  getUsageReadings(hostId?: string): Promise<UsageReadingsSnapshot> {
    return this.readingsStore
      ? this.readingsStore.getSnapshot(hostId)
      : Promise.resolve(createEmptyUsageReadingsSnapshot())
  }

  deleteAccountReadings(
    provider: ProviderRateLimits['provider'],
    accountId: string,
    hostId = LOCAL_USAGE_READINGS_HOST_ID
  ): void {
    if (provider === 'antigravity') {
      this.antigravitySnapshotGeneration += 1
    }
    this.readingsStore?.deleteAccount(hostId, provider, accountId)
  }

  protected recordAntigravityReadings(
    accounts: readonly AntigravityAccountUsage[],
    readGeneration?: number
  ): void {
    // A removal that raced this read must not bring the removed account's readings back.
    if (readGeneration !== undefined && readGeneration !== this.antigravitySnapshotGeneration) {
      return
    }
    this.readingsStore?.recordAntigravityAccounts(LOCAL_USAGE_READINGS_HOST_ID, accounts)
  }

  protected recordUsageReading(
    limits: ProviderRateLimits | null | undefined,
    explicitAccountKey?: string | null
  ): void {
    this.readingsStore?.recordProviderLimits(
      LOCAL_USAGE_READINGS_HOST_ID,
      limits,
      explicitAccountKey
    )
  }

  setUsageHistoryRecorder(recorder: UsageHistoryRecorder): void {
    this.usageHistory = recorder
    recorder.record(this.state)
    // A client that read state before the saved history loaded gets it without waiting for a poll.
    void recorder.loaded.then(() => this.usageHistory === recorder && this.pushToRenderer())
  }

  protected recordLiveUsagePersistence(
    next: InternalRateLimitState,
    _provider: 'claude' | 'codex'
  ): boolean {
    return this.usageHistory?.record(next) ?? false
  }

  protected override updateState(next: InternalRateLimitState): void {
    const previous = this.state
    super.updateState(next)
    if (!this.readingsStore) {
      return
    }
    const before = new Map(Object.entries(previous))
    for (const [key, limits] of Object.entries(next)) {
      if (limits !== before.get(key)) {
        this.recordUsageReading(limits)
      }
    }
  }
}
