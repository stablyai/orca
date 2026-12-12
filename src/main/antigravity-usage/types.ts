import type {
  TokenUsageDailyAggregate,
  TokenUsageSession
} from '../usage/rollups/token-usage-projections'
import type { UsageProviderStoreState } from '../usage/provider-lifecycle/usage-provider-store-contract'
export type AntigravityUsageDailyAggregate = TokenUsageDailyAggregate
export type AntigravityUsageSession = TokenUsageSession
export type AntigravityUsagePersistedState = Omit<
  UsageProviderStoreState<'processedFiles'>,
  'sessions' | 'dailyAggregates'
> & {
  sessions: TokenUsageSession[]
  dailyAggregates: TokenUsageDailyAggregate[]
}
