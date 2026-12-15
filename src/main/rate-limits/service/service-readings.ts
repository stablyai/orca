import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../shared/agent-accounts/host-system-default-usage'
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

export type UsageReadingEvent =
  | { kind: 'reading'; limits: ProviderRateLimits; explicitAccountKey?: string | null }
  | { kind: 'resetCredit'; provider: 'claude' | 'codex'; accountKey: string }

export abstract class RateLimitServiceReadings extends RateLimitServiceState {
  protected readingsStore: UsageReadingsStore | null = null
  private readonly usageEventListeners = new Set<(event: UsageReadingEvent) => void>()
  private readonly lastAgyReadingUpdatedAt = new Map<string, number>()

  onUsageEvent(listener: (event: UsageReadingEvent) => void): () => void {
    this.usageEventListeners.add(listener)
    return () => {
      this.usageEventListeners.delete(listener)
    }
  }

  protected emitClaudeResetCredit(accountId: string | null): void {
    const key =
      this.usageReadingAccounts.claude?.provenance === 'system'
        ? HOST_SYSTEM_DEFAULT_USAGE_IDS.claude
        : (accountId ?? HOST_SYSTEM_DEFAULT_USAGE_IDS.claude)
    this.notifyUsageEvent({ kind: 'resetCredit', provider: 'claude', accountKey: key })
  }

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
      this.lastAgyReadingUpdatedAt.delete(accountId)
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
    if (this.antigravityFetchTarget.runtime !== 'host') {
      return
    }
    for (const a of accounts) {
      if (a.rateLimits?.status !== 'ok') {
        continue
      }
      const prev = this.lastAgyReadingUpdatedAt.get(a.accountId)
      if (prev !== undefined && a.rateLimits.updatedAt <= prev) {
        continue
      }
      this.lastAgyReadingUpdatedAt.set(a.accountId, a.rateLimits.updatedAt)
      if (
        this.usageEventListeners.size &&
        (prev !== undefined || Date.now() - a.rateLimits.updatedAt <= 60_000)
      ) {
        this.notifyUsageEvent({
          kind: 'reading',
          limits: a.rateLimits,
          explicitAccountKey: a.accountId
        })
      }
    }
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
    if (limits?.status === 'ok' && this.usageEventListeners.size) {
      this.notifyUsageEvent({ kind: 'reading', limits, explicitAccountKey })
    }
  }

  private notifyUsageEvent(event: UsageReadingEvent): void {
    for (const listener of Array.from(this.usageEventListeners)) {
      try {
        listener(event)
      } catch (error) {
        console.warn('[rate-limits] usage event listener failed', error)
      }
    }
  }

  protected override updateState(next: InternalRateLimitState): void {
    const previous = this.state
    super.updateState(next)
    if (!this.readingsStore && !this.usageEventListeners.size) {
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
