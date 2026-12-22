import type { UsageProviderStoreState } from '../usage/provider-lifecycle/usage-provider-store-contract'
import type { UsageEventAggregationResult } from '../usage/rollups/usage-event-aggregation'
import type { UsageDailyAggregate, UsageSession } from '../usage/rollups/usage-rollup-records'

export type LumoUsageMetric = Record<never, never>
export type LumoUsageSession = UsageSession<LumoUsageMetric>
export type LumoUsageDailyAggregate = UsageDailyAggregate<LumoUsageMetric>

export type LumoUsagePersistedFile = UsageEventAggregationResult<LumoUsageMetric> & {
  path: string
  mtimeMs: number
  size: number
}

export type LumoUsagePersistedState = UsageProviderStoreState<'processedFiles'> &
  UsageEventAggregationResult<LumoUsageMetric> & { processedFiles: LumoUsagePersistedFile[] }
