import type {
  TokenUsageBreakdownKind,
  TokenUsageRange,
  TokenUsageScope,
  TokenUsageSnapshot
} from '../../../../shared/agent-usage/analytics/token-usage-types'
import type { UsageProviderStoreState } from '../../provider-lifecycle/usage-provider-store-contract'
import { UsageProviderStoreLifecycle } from '../../provider-lifecycle/usage-provider-store-lifecycle'
import type { UsageEventAggregationResult } from '../../rollups/usage-event-aggregation'
import { buildScopedUsageRecentSessions } from '../../rollups/scoped-recent-session-rows'
import { filterUsageDaily, filterUsageSessions } from '../range-query/usage-scope-filters'
import {
  buildTokenUsageBreakdownRows,
  buildTokenUsageDailyPoints,
  buildTokenUsageSummary
} from './snapshot-rollups'

type TokenUsageRows = UsageEventAggregationResult<Record<never, never>>

export abstract class TokenUsageStore<
  State extends UsageProviderStoreState<'processedFiles'> & TokenUsageRows,
  DataPresenceKey extends string
> extends UsageProviderStoreLifecycle<'processedFiles', State, DataPresenceKey> {
  protected abstract dataPresence(hasData: boolean): Record<DataPresenceKey, boolean>

  getSnapshot(
    scope: TokenUsageScope,
    range: TokenUsageRange,
    recentSessionLimit = 10
  ): TokenUsageSnapshot<DataPresenceKey> {
    const { dailyAggregates, sessions } = this.filteredRows(scope, range)
    return {
      scanState: this.getScanState(),
      summary: this.summary(scope, range, { dailyAggregates, sessions }),
      daily: buildTokenUsageDailyPoints(dailyAggregates),
      modelBreakdown: buildTokenUsageBreakdownRows('model', scope, dailyAggregates, sessions),
      projectBreakdown: buildTokenUsageBreakdownRows('project', scope, dailyAggregates, sessions),
      recentSessions: buildScopedUsageRecentSessions(scope, sessions, recentSessionLimit)
    }
  }

  async getSummary(scope: TokenUsageScope, range: TokenUsageRange) {
    await this.refresh(false)
    return this.summary(scope, range, this.filteredRows(scope, range))
  }

  async getDaily(scope: TokenUsageScope, range: TokenUsageRange) {
    await this.refresh(false)
    return buildTokenUsageDailyPoints(filterUsageDaily(this.state.dailyAggregates, scope, range))
  }

  async getBreakdown(
    scope: TokenUsageScope,
    range: TokenUsageRange,
    kind: TokenUsageBreakdownKind
  ) {
    await this.refresh(false)
    const { dailyAggregates, sessions } = this.filteredRows(scope, range)
    return buildTokenUsageBreakdownRows(kind, scope, dailyAggregates, sessions)
  }

  async getRecentSessions(scope: TokenUsageScope, range: TokenUsageRange, limit = 10) {
    await this.refresh(false)
    return buildScopedUsageRecentSessions(
      scope,
      filterUsageSessions(this.state.sessions, scope, range),
      limit
    )
  }

  private filteredRows(scope: TokenUsageScope, range: TokenUsageRange): TokenUsageRows {
    return {
      dailyAggregates: filterUsageDaily(this.state.dailyAggregates, scope, range),
      sessions: filterUsageSessions(this.state.sessions, scope, range)
    }
  }

  private summary(scope: TokenUsageScope, range: TokenUsageRange, rows: TokenUsageRows) {
    return {
      ...buildTokenUsageSummary(scope, range, rows.dailyAggregates, rows.sessions),
      ...this.dataPresence(rows.sessions.length > 0 || rows.dailyAggregates.length > 0)
    }
  }
}
