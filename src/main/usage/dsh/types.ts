import type { UsageProviderStoreState } from '../provider-lifecycle/usage-provider-store-contract'
import type { UsageDailyAggregate, UsageSession } from '../rollups/usage-rollup-records'

export type DshUsageMetric = { cacheCreationTokens: number }
export type DshUsageSession = UsageSession<DshUsageMetric>
export type DshUsageDailyAggregate = UsageDailyAggregate<DshUsageMetric> & {
  sessionIds: string[]
}

export type DshUsagePersistedState = Omit<
  UsageProviderStoreState<'processedFiles'>,
  'sessions' | 'dailyAggregates'
> & {
  timeZone: string | null
  sessions: DshUsageSession[]
  dailyAggregates: DshUsageDailyAggregate[]
}
