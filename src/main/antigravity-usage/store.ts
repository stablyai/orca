import { join } from 'node:path'
import type {
  AntigravityUsageBreakdownKind,
  AntigravityUsageBreakdownRow,
  AntigravityUsageDailyPoint,
  AntigravityUsageRange,
  AntigravityUsageScope,
  AntigravityUsageSessionRow,
  AntigravityUsageSnapshot,
  AntigravityUsageSummary
} from '../../shared/agent-usage/analytics/antigravity-usage-types'
import type { UsageStoreHost } from '../usage/usage-store-host'
import { UsageProviderStoreLifecycle } from '../usage/provider-lifecycle/usage-provider-store-lifecycle'
import { combineSessions } from './aggregation'
import {
  filterUsageDaily,
  filterUsageSessions
} from '../usage/reporting/range-query/usage-scope-filters'
import {
  scanAntigravityUsageViaWorker,
  splitUsageCacheFileViaWorker
} from '../usage/scan-worker/usage-scan-worker-spawn'
import {
  getDefaultAntigravityUsageState,
  normalizeAntigravityUsageState
} from './persisted-state-normalization'
import {
  buildAntigravityUsageBreakdownRows,
  buildAntigravityUsageDailyPoints,
  buildAntigravityUsageRecentSessions,
  buildAntigravityUsageSummary
} from './snapshot-rollups'
import type { AntigravityUsagePersistedState } from './types'

export class AntigravityUsageStore extends UsageProviderStoreLifecycle<
  'processedFiles',
  AntigravityUsagePersistedState,
  'hasAnyAntigravityData'
> {
  constructor(host: UsageStoreHost) {
    super(host, {
      logTag: '[antigravity-usage]',
      resolveCacheFile: () => join(host.userDataPath, 'orca-antigravity-usage.json'),
      createDefaultState: getDefaultAntigravityUsageState,
      normalizeState: normalizeAntigravityUsageState,
      sourceKey: 'processedFiles',
      dataPresenceKey: 'hasAnyAntigravityData',
      scan: async (worktrees, sourceCache) => {
        const result = await scanAntigravityUsageViaWorker({
          operation: 'scan',
          providerId: 'antigravity',
          worktrees,
          sourceCache,
          userData: host.userDataPath
        })
        host.signal.throwIfAborted()
        this.state.scanState.coverage = result.coverage
        this.state.reportTimeZone = result.reportTimeZone
        return result
      },
      splitCacheFile: splitUsageCacheFileViaWorker
    })
  }

  override async refresh(force = false) {
    await this.ensureLoaded()
    const zone = this.state.reportTimeZone
    return super.refresh(
      force || (!!zone && zone !== Intl.DateTimeFormat().resolvedOptions().timeZone)
    )
  }

  getSnapshot(
    scope: AntigravityUsageScope,
    range: AntigravityUsageRange,
    recentSessionLimit = 10
  ): AntigravityUsageSnapshot {
    const rows = this.filtered(scope, range)
    const { daily, sessions } = rows
    return {
      scanState: this.getScanState(),
      summary: this.buildSummary(scope, range, rows),
      daily: buildAntigravityUsageDailyPoints(daily),
      modelBreakdown: buildAntigravityUsageBreakdownRows('model', scope, daily, sessions),
      projectBreakdown: buildAntigravityUsageBreakdownRows('project', scope, daily, sessions),
      recentSessions: buildAntigravityUsageRecentSessions(sessions, recentSessionLimit)
    }
  }

  async getSummary(
    scope: AntigravityUsageScope,
    range: AntigravityUsageRange
  ): Promise<AntigravityUsageSummary> {
    await this.refresh(false)
    return this.buildSummary(scope, range)
  }

  async getDaily(
    scope: AntigravityUsageScope,
    range: AntigravityUsageRange
  ): Promise<AntigravityUsageDailyPoint[]> {
    await this.refresh(false)
    return buildAntigravityUsageDailyPoints(
      filterUsageDaily(this.state.dailyAggregates, scope, range)
    )
  }

  async getBreakdown(
    scope: AntigravityUsageScope,
    range: AntigravityUsageRange,
    kind: AntigravityUsageBreakdownKind
  ): Promise<AntigravityUsageBreakdownRow[]> {
    await this.refresh(false)
    const { daily, sessions } = this.filtered(scope, range)
    return buildAntigravityUsageBreakdownRows(kind, scope, daily, sessions)
  }

  async getRecentSessions(
    scope: AntigravityUsageScope,
    range: AntigravityUsageRange,
    limit = 10
  ): Promise<AntigravityUsageSessionRow[]> {
    await this.refresh(false)
    return buildAntigravityUsageRecentSessions(this.getFilteredSessions(scope, range), limit)
  }

  private buildSummary(
    scope: AntigravityUsageScope,
    range: AntigravityUsageRange,
    { daily, sessions } = this.filtered(scope, range)
  ): AntigravityUsageSummary {
    return buildAntigravityUsageSummary(scope, range, daily, sessions)
  }

  private filtered(scope: AntigravityUsageScope, range: AntigravityUsageRange) {
    return {
      daily: filterUsageDaily(this.state.dailyAggregates, scope, range),
      sessions: this.getFilteredSessions(scope, range)
    }
  }

  private getFilteredSessions(scope: AntigravityUsageScope, range: AntigravityUsageRange) {
    return combineSessions(filterUsageSessions(this.state.sessions, scope, range))
  }
}
