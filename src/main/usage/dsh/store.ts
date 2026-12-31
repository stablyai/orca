import { join } from 'node:path'
import type {
  DshUsageBreakdownKind,
  DshUsageBreakdownRow,
  DshUsageDailyPoint,
  DshUsageRange,
  DshUsageScope,
  DshUsageSessionRow,
  DshUsageSnapshot,
  DshUsageSummary
} from '#shared/agent-usage/analytics/dsh-usage-types'
import type { UsageStoreHost } from '../usage-store-host'
import { UsageProviderStoreLifecycle } from '../provider-lifecycle/usage-provider-store-lifecycle'
import { splitUsageCacheFileViaWorker } from '../scan-worker/usage-scan-worker-spawn'
import { filterUsageDaily, filterUsageSessions } from '../reporting/range-query/usage-scope-filters'
import { dshUsageProvider } from './dsh-usage-provider'
import { getDefaultDshUsageState, normalizeDshUsageState } from './persisted-state-normalization'
import {
  buildDshRecentSessions,
  buildDshUsageBreakdownRows,
  buildDshUsageDailyPoints,
  buildDshUsageSummary
} from './snapshot-rollups'
import type { DshUsageDailyAggregate, DshUsagePersistedState, DshUsageSession } from './types'

export class DshUsageStore extends UsageProviderStoreLifecycle<
  'processedFiles',
  DshUsagePersistedState,
  'hasAnyDshData'
> {
  constructor(host: UsageStoreHost) {
    super(host, {
      logTag: '[dsh-usage]',
      resolveCacheFile: () => join(host.userDataPath, 'orca-dsh-usage.json'),
      createDefaultState: getDefaultDshUsageState,
      normalizeState: normalizeDshUsageState,
      sourceKey: 'processedFiles',
      dataPresenceKey: 'hasAnyDshData',
      scan: dshUsageProvider.scan,
      splitCacheFile: splitUsageCacheFileViaWorker
    })
  }

  getSnapshot(
    scope: DshUsageScope,
    range: DshUsageRange,
    recentSessionLimit = 10
  ): DshUsageSnapshot {
    const daily = this.getFilteredDaily(scope, range)
    const sessions = this.getFilteredSessions(scope, range)
    return {
      scanState: this.getScanState(),
      summary: buildDshUsageSummary(scope, range, daily, sessions),
      daily: buildDshUsageDailyPoints(daily),
      modelBreakdown: buildDshUsageBreakdownRows('model', scope, daily, sessions),
      projectBreakdown: buildDshUsageBreakdownRows('project', scope, daily, sessions),
      recentSessions: buildDshRecentSessions(scope, sessions, recentSessionLimit)
    }
  }

  async getSummary(scope: DshUsageScope, range: DshUsageRange): Promise<DshUsageSummary> {
    await this.refresh(false)
    return this.buildSummary(scope, range)
  }

  async getDaily(scope: DshUsageScope, range: DshUsageRange): Promise<DshUsageDailyPoint[]> {
    await this.refresh(false)
    return buildDshUsageDailyPoints(this.getFilteredDaily(scope, range))
  }

  async getBreakdown(
    scope: DshUsageScope,
    range: DshUsageRange,
    kind: DshUsageBreakdownKind
  ): Promise<DshUsageBreakdownRow[]> {
    await this.refresh(false)
    return this.buildBreakdown(scope, range, kind)
  }

  async getRecentSessions(
    scope: DshUsageScope,
    range: DshUsageRange,
    limit = 10
  ): Promise<DshUsageSessionRow[]> {
    await this.refresh(false)
    return buildDshRecentSessions(scope, this.getFilteredSessions(scope, range), limit)
  }

  private buildSummary(scope: DshUsageScope, range: DshUsageRange): DshUsageSummary {
    return buildDshUsageSummary(
      scope,
      range,
      this.getFilteredDaily(scope, range),
      this.getFilteredSessions(scope, range)
    )
  }

  private buildBreakdown(
    scope: DshUsageScope,
    range: DshUsageRange,
    kind: DshUsageBreakdownKind
  ): DshUsageBreakdownRow[] {
    return buildDshUsageBreakdownRows(
      kind,
      scope,
      this.getFilteredDaily(scope, range),
      this.getFilteredSessions(scope, range)
    )
  }

  private getFilteredDaily(scope: DshUsageScope, range: DshUsageRange): DshUsageDailyAggregate[] {
    return filterUsageDaily(this.state.dailyAggregates, scope, range)
  }

  private getFilteredSessions(scope: DshUsageScope, range: DshUsageRange): DshUsageSession[] {
    return filterUsageSessions(this.state.sessions, scope, range)
  }
}
