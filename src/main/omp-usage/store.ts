import { join } from 'node:path'
import type {
  OmpUsageBreakdownKind,
  OmpUsageBreakdownRow,
  OmpUsageDailyPoint,
  OmpUsageRange,
  OmpUsageScope,
  OmpUsageSessionRow,
  OmpUsageSnapshot,
  OmpUsageSummary
} from '../../shared/agent-usage/analytics/omp-usage-types'
import type { UsageStoreHost } from '../usage/usage-store-host'
import { UsageProviderStoreLifecycle } from '../usage/provider-lifecycle/usage-provider-store-lifecycle'
import { splitUsageCacheFileViaWorker } from '../usage/scan-worker/usage-scan-worker-spawn'
import {
  filterUsageDaily,
  filterUsageSessions
} from '../usage/reporting/range-query/usage-scope-filters'
import { ompUsageProvider } from './omp-usage-provider'
import { getDefaultOmpUsageState, normalizeOmpUsageState } from './persisted-state-normalization'
import {
  buildOmpUsageBreakdownRows,
  buildOmpUsageDailyPoints,
  buildOmpUsageSummary
} from './snapshot-rollups'
import { buildScopedUsageRecentSessions } from '../usage/rollups/scoped-recent-session-rows'
import type { OmpUsageDailyAggregate, OmpUsagePersistedState, OmpUsageSession } from './types'

export class OmpUsageStore extends UsageProviderStoreLifecycle<
  'processedFiles',
  OmpUsagePersistedState,
  'hasAnyOmpData'
> {
  constructor(host: UsageStoreHost) {
    super(host, {
      logTag: '[omp-usage]',
      resolveCacheFile: () => join(host.userDataPath, 'orca-omp-usage.json'),
      createDefaultState: getDefaultOmpUsageState,
      normalizeState: normalizeOmpUsageState,
      sourceKey: 'processedFiles',
      dataPresenceKey: 'hasAnyOmpData',
      scan: ompUsageProvider.scan,
      splitCacheFile: splitUsageCacheFileViaWorker
    })
  }

  getSnapshot(
    scope: OmpUsageScope,
    range: OmpUsageRange,
    recentSessionLimit = 10
  ): OmpUsageSnapshot {
    const daily = this.getFilteredDaily(scope, range)
    const sessions = this.getFilteredSessions(scope, range)
    return {
      scanState: this.getScanState(),
      summary: buildOmpUsageSummary(scope, range, daily, sessions),
      daily: buildOmpUsageDailyPoints(daily),
      modelBreakdown: buildOmpUsageBreakdownRows('model', scope, daily, sessions),
      projectBreakdown: buildOmpUsageBreakdownRows('project', scope, daily, sessions),
      recentSessions: buildScopedUsageRecentSessions(scope, sessions, recentSessionLimit)
    }
  }

  async getSummary(scope: OmpUsageScope, range: OmpUsageRange): Promise<OmpUsageSummary> {
    await this.refresh(false)
    return this.buildSummary(scope, range)
  }

  async getDaily(scope: OmpUsageScope, range: OmpUsageRange): Promise<OmpUsageDailyPoint[]> {
    await this.refresh(false)
    return buildOmpUsageDailyPoints(this.getFilteredDaily(scope, range))
  }

  async getBreakdown(
    scope: OmpUsageScope,
    range: OmpUsageRange,
    kind: OmpUsageBreakdownKind
  ): Promise<OmpUsageBreakdownRow[]> {
    await this.refresh(false)
    return this.buildBreakdown(scope, range, kind)
  }

  async getRecentSessions(
    scope: OmpUsageScope,
    range: OmpUsageRange,
    limit = 10
  ): Promise<OmpUsageSessionRow[]> {
    await this.refresh(false)
    return buildScopedUsageRecentSessions(scope, this.getFilteredSessions(scope, range), limit)
  }

  private buildSummary(scope: OmpUsageScope, range: OmpUsageRange): OmpUsageSummary {
    return buildOmpUsageSummary(
      scope,
      range,
      this.getFilteredDaily(scope, range),
      this.getFilteredSessions(scope, range)
    )
  }

  private buildBreakdown(
    scope: OmpUsageScope,
    range: OmpUsageRange,
    kind: OmpUsageBreakdownKind
  ): OmpUsageBreakdownRow[] {
    return buildOmpUsageBreakdownRows(
      kind,
      scope,
      this.getFilteredDaily(scope, range),
      this.getFilteredSessions(scope, range)
    )
  }

  private getFilteredDaily(scope: OmpUsageScope, range: OmpUsageRange): OmpUsageDailyAggregate[] {
    return filterUsageDaily(this.state.dailyAggregates, scope, range)
  }

  private getFilteredSessions(scope: OmpUsageScope, range: OmpUsageRange): OmpUsageSession[] {
    return filterUsageSessions(this.state.sessions, scope, range)
  }
}
