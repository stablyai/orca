import type {
  AntigravityAccountUsage,
  ProviderRateLimits
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  createEmptyUsageReadingsSnapshot,
  LOCAL_USAGE_READINGS_HOST_ID,
  type UsageReadingsSnapshot
} from '#shared/agent-usage/rate-limits/usage-readings-types'
import type { UsageReadingsStore } from '../readings/usage-readings-store'
import { isUnattributedAntigravityReading } from '#shared/agent-usage/rate-limits/antigravity-unconfirmed-usage'
import type { InternalRateLimitState } from './service-types'

/** Keeps each reading in the saved per-account history. */
export class UsageReadingHistory {
  store: UsageReadingsStore | null = null

  constructor(private readonly hasAntigravityAccounts: () => boolean) {}

  getSnapshot(hostId?: string): Promise<UsageReadingsSnapshot> {
    return this.store
      ? this.store.getSnapshot(hostId)
      : Promise.resolve(createEmptyUsageReadingsSnapshot())
  }

  deleteAccount(
    provider: ProviderRateLimits['provider'],
    accountId: string,
    hostId = LOCAL_USAGE_READINGS_HOST_ID
  ): void {
    this.store?.deleteAccount(hostId, provider, accountId)
  }

  recordAntigravity(accounts: readonly AntigravityAccountUsage[]): void {
    this.store?.recordAntigravityAccounts(LOCAL_USAGE_READINGS_HOST_ID, accounts)
  }

  record(limits: ProviderRateLimits | null | undefined, explicitAccountKey?: string | null): void {
    if (isUnattributedAntigravityReading(limits)) {
      return
    }
    if (
      !explicitAccountKey &&
      limits?.provider === 'antigravity' &&
      this.hasAntigravityAccounts() &&
      !limits.usageMetadata?.account?.id
    ) {
      return
    }
    this.store?.recordProviderLimits(LOCAL_USAGE_READINGS_HOST_ID, limits, explicitAccountKey)
  }

  recordChanges(previous: InternalRateLimitState, next: InternalRateLimitState): void {
    if (!this.store) {
      return
    }
    const before = new Map(Object.entries(previous))
    for (const [key, limits] of Object.entries(next)) {
      if (key !== 'devin' && limits !== before.get(key)) {
        this.record(limits)
      }
    }
  }
}
