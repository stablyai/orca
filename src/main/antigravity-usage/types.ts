import type { AntigravityUsageCoverage } from '../../shared/agent-usage/analytics/antigravity-usage-types'
import type {
  TokenUsageDailyAggregate,
  TokenUsageSession
} from '../usage/rollups/token-usage-projections'
import type { UsageProviderStoreState } from '../usage/provider-lifecycle/usage-provider-store-contract'
export type AntigravityUsageDailyAggregate = TokenUsageDailyAggregate & {
  reasoningIncomplete?: boolean
}
export type AntigravityUsageSession = TokenUsageSession
export type AntigravityUsagePersistedState = Omit<
  UsageProviderStoreState<'processedFiles'>,
  'sessions' | 'dailyAggregates'
> & {
  scanState: { coverage?: AntigravityUsageCoverage }
  sessions: TokenUsageSession[]
  dailyAggregates: AntigravityUsageDailyAggregate[]
}
