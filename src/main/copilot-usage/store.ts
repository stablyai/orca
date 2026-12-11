import { join } from 'node:path'
import type {
  CopilotUsageBreakdownKind,
  CopilotUsageBreakdownRow,
  CopilotUsageDailyPoint,
  CopilotUsageRange,
  CopilotUsageScope,
  CopilotUsageSessionRow,
  CopilotUsageSnapshot,
  CopilotUsageSummary
} from '../../shared/agent-usage/analytics/copilot-usage-types'
import type { UsageStoreHost } from '../usage/usage-store-host'
import { UsageProviderStoreLifecycle } from '../usage/provider-lifecycle/usage-provider-store-lifecycle'
import { splitUsageCacheFileViaWorker } from '../usage/scan-worker/usage-scan-worker-spawn'
import {
  filterUsageDaily,
  filterUsageSessions
} from '../usage/reporting/range-query/usage-scope-filters'
import { copilotUsageProvider } from './copilot-usage-provider'
import {
  getDefaultCopilotUsageState,
  normalizeCopilotUsageState
} from './persisted-state-normalization'
import {
  buildCopilotUsageBreakdownRows,
  buildCopilotUsageDailyPoints,
  buildCopilotUsageRecentSessions,
  buildCopilotUsageSummary
} from './snapshot-rollups'
import type {
  CopilotUsageDailyAggregate,
  CopilotUsagePersistedState,
  CopilotUsageSession
} from './types'

export class CopilotUsageStore extends UsageProviderStoreLifecycle<
  'processedDatabases',
  CopilotUsagePersistedState,
  'hasAnyCopilotData'
> {
  constructor(host: UsageStoreHost) {
    super(host, {
      logTag: '[copilot-usage]',
      resolveCacheFile: () => join(host.userDataPath, 'orca-copilot-usage.json'),
      createDefaultState: getDefaultCopilotUsageState,
      normalizeState: normalizeCopilotUsageState,
      sourceKey: 'processedDatabases',
      dataPresenceKey: 'hasAnyCopilotData',
      scan: async (worktrees, sourceCache) => {
        const wslHomeDirs = await host.wslHomeDirs()
        host.signal.throwIfAborted()
        return copilotUsageProvider.scan(worktrees, sourceCache, wslHomeDirs)
      },
      splitCacheFile: splitUsageCacheFileViaWorker
    })
  }

  getSnapshot(
    scope: CopilotUsageScope,
    range: CopilotUsageRange,
    recentSessionLimit = 10
  ): CopilotUsageSnapshot {
    const daily = this.getFilteredDaily(scope, range)
    const sessions = this.getFilteredSessions(scope, range)
    return {
      scanState: this.getScanState(),
      summary: buildCopilotUsageSummary(scope, range, daily, sessions),
      daily: buildCopilotUsageDailyPoints(daily),
      modelBreakdown: buildCopilotUsageBreakdownRows('model', scope, daily, sessions),
      projectBreakdown: buildCopilotUsageBreakdownRows('project', scope, daily, sessions),
      recentSessions: buildCopilotUsageRecentSessions(sessions, recentSessionLimit)
    }
  }

  async getSummary(
    scope: CopilotUsageScope,
    range: CopilotUsageRange
  ): Promise<CopilotUsageSummary> {
    await this.refresh(false)
    return this.buildSummary(scope, range)
  }

  async getDaily(
    scope: CopilotUsageScope,
    range: CopilotUsageRange
  ): Promise<CopilotUsageDailyPoint[]> {
    await this.refresh(false)
    return buildCopilotUsageDailyPoints(this.getFilteredDaily(scope, range))
  }

  async getBreakdown(
    scope: CopilotUsageScope,
    range: CopilotUsageRange,
    kind: CopilotUsageBreakdownKind
  ): Promise<CopilotUsageBreakdownRow[]> {
    await this.refresh(false)
    return this.buildBreakdown(scope, range, kind)
  }

  async getRecentSessions(
    scope: CopilotUsageScope,
    range: CopilotUsageRange,
    limit = 10
  ): Promise<CopilotUsageSessionRow[]> {
    await this.refresh(false)
    return buildCopilotUsageRecentSessions(this.getFilteredSessions(scope, range), limit)
  }

  private buildSummary(scope: CopilotUsageScope, range: CopilotUsageRange): CopilotUsageSummary {
    return buildCopilotUsageSummary(
      scope,
      range,
      this.getFilteredDaily(scope, range),
      this.getFilteredSessions(scope, range)
    )
  }

  private buildBreakdown(
    scope: CopilotUsageScope,
    range: CopilotUsageRange,
    kind: CopilotUsageBreakdownKind
  ): CopilotUsageBreakdownRow[] {
    return buildCopilotUsageBreakdownRows(
      kind,
      scope,
      this.getFilteredDaily(scope, range),
      this.getFilteredSessions(scope, range)
    )
  }

  private getFilteredDaily(
    scope: CopilotUsageScope,
    range: CopilotUsageRange
  ): CopilotUsageDailyAggregate[] {
    return filterUsageDaily(this.state.dailyAggregates, scope, range)
  }

  private getFilteredSessions(
    scope: CopilotUsageScope,
    range: CopilotUsageRange
  ): CopilotUsageSession[] {
    return filterUsageSessions(this.state.sessions, scope, range)
  }
}
