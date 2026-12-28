import { join } from 'node:path'
import type {
  GrokUsageBreakdownKind,
  GrokUsageBreakdownRow,
  GrokUsageDailyPoint,
  GrokUsageRange,
  GrokUsageScope,
  GrokUsageSessionRow,
  GrokUsageSnapshot,
  GrokUsageSummary
} from '#shared/agent-usage/analytics/grok-usage-types'
import type { UsageStoreHost } from '../usage-store-host'
import { getUsageTimeZoneKey } from '../reporting/range-query/usage-calendar-range'
import { UsageProviderStoreLifecycle } from '../provider-lifecycle/usage-provider-store-lifecycle'
import { splitUsageCacheFileViaWorker } from '../scan-worker/usage-scan-worker-spawn'
import { filterUsageDaily, filterUsageSessions } from '../reporting/range-query/usage-scope-filters'
import { grokUsageProvider } from './grok-usage-provider'
import { getDefaultGrokUsageState, normalizeGrokUsageState } from './persisted-state-normalization'
import {
  buildGrokUsageBreakdownRows,
  buildGrokUsageDailyPoints,
  buildGrokUsageSummary
} from './snapshot-rollups'
import { buildScopedUsageSessionRow } from '../rollups/scoped-recent-session-rows'
import type { GrokUsageDailyAggregate, GrokUsagePersistedState, GrokUsageSession } from './types'

export class GrokUsageStore extends UsageProviderStoreLifecycle<
  'processedFiles',
  GrokUsagePersistedState,
  'hasAnyGrokData'
> {
  constructor(host: UsageStoreHost) {
    super(host, {
      logTag: '[grok-usage]',
      resolveCacheFile: () => join(host.userDataPath, 'orca-grok-usage.json'),
      createDefaultState: getDefaultGrokUsageState,
      normalizeState: normalizeGrokUsageState,
      serializeReport: ({ processedFiles: _files, ...report }) =>
        JSON.stringify({ ...report, timeZone: getUsageTimeZoneKey() }),
      sourceKey: 'processedFiles',
      dataPresenceKey: 'hasAnyGrokData',
      scan: grokUsageProvider.scan,
      splitCacheFile: splitUsageCacheFileViaWorker
    })
  }

  getSnapshot(
    scope: GrokUsageScope,
    range: GrokUsageRange,
    recentSessionLimit = 10
  ): GrokUsageSnapshot {
    const daily = this.getFilteredDaily(scope, range)
    const sessions = this.getFilteredSessions(scope, range)
    return {
      scanState: this.getScanState(),
      summary: buildGrokUsageSummary(scope, range, daily, sessions),
      daily: buildGrokUsageDailyPoints(daily),
      modelBreakdown: buildGrokUsageBreakdownRows('model', scope, daily, sessions),
      projectBreakdown: buildGrokUsageBreakdownRows('project', scope, daily, sessions),
      recentSessions: recentSessions(scope, sessions, recentSessionLimit)
    }
  }

  async getSummary(scope: GrokUsageScope, range: GrokUsageRange): Promise<GrokUsageSummary> {
    await this.refresh(false)
    return this.buildSummary(scope, range)
  }

  async getDaily(scope: GrokUsageScope, range: GrokUsageRange): Promise<GrokUsageDailyPoint[]> {
    await this.refresh(false)
    return buildGrokUsageDailyPoints(this.getFilteredDaily(scope, range))
  }

  async getBreakdown(
    scope: GrokUsageScope,
    range: GrokUsageRange,
    kind: GrokUsageBreakdownKind
  ): Promise<GrokUsageBreakdownRow[]> {
    await this.refresh(false)
    return this.buildBreakdown(scope, range, kind)
  }

  async getRecentSessions(
    scope: GrokUsageScope,
    range: GrokUsageRange,
    limit = 10
  ): Promise<GrokUsageSessionRow[]> {
    await this.refresh(false)
    return recentSessions(scope, this.getFilteredSessions(scope, range), limit)
  }

  private buildSummary(scope: GrokUsageScope, range: GrokUsageRange): GrokUsageSummary {
    return buildGrokUsageSummary(
      scope,
      range,
      this.getFilteredDaily(scope, range),
      this.getFilteredSessions(scope, range)
    )
  }

  private buildBreakdown(
    scope: GrokUsageScope,
    range: GrokUsageRange,
    kind: GrokUsageBreakdownKind
  ): GrokUsageBreakdownRow[] {
    return buildGrokUsageBreakdownRows(
      kind,
      scope,
      this.getFilteredDaily(scope, range),
      this.getFilteredSessions(scope, range)
    )
  }

  private getFilteredDaily(
    scope: GrokUsageScope,
    range: GrokUsageRange
  ): GrokUsageDailyAggregate[] {
    return filterUsageDaily(this.state.dailyAggregates, scope, range)
  }

  private getFilteredSessions(scope: GrokUsageScope, range: GrokUsageRange): GrokUsageSession[] {
    return filterUsageSessions(this.state.sessions, scope, range)
  }
}

function recentSessions(
  scope: GrokUsageScope,
  sessions: GrokUsageSession[],
  limit: number
): GrokUsageSessionRow[] {
  return sessions.slice(0, limit).map((session) => ({
    ...buildScopedUsageSessionRow(session, scope),
    cacheCreationTokens: session.cacheCreationTokens
  }))
}
