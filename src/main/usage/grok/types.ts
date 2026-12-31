import type { GrokUsageTokenTotals } from '#shared/agent-usage/analytics/grok-usage-types'
import type { GrokUsagePersistedFile } from '../../grok-usage/types'
import type { UsageProviderStoreState } from '../provider-lifecycle/usage-provider-store-contract'
import type { UsageDailyAggregate, UsageSession } from '../rollups/usage-rollup-records'

export type GrokUsageMetric = Pick<GrokUsageTokenTotals, 'cacheCreationTokens'>
export type GrokUsageSession = UsageSession<GrokUsageMetric>
export type GrokUsageDailyAggregate = UsageDailyAggregate<GrokUsageMetric>
export type GrokUsageScanResult = {
  sessions: GrokUsageSession[]
  dailyAggregates: GrokUsageDailyAggregate[]
  timeZone: string
}
export type GrokUsagePersistedState = Pick<
  UsageProviderStoreState<'processedFiles'>,
  'schemaVersion' | 'worktreeFingerprint' | 'scanState' | 'timeZone'
> & {
  processedFiles: GrokUsagePersistedFile[]
  sessions: GrokUsageSession[]
  dailyAggregates: GrokUsageDailyAggregate[]
}
