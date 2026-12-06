import { join } from 'node:path'
import type {
  QwenUsageBreakdownKind,
  QwenUsageBreakdownRow,
  QwenUsageDailyPoint,
  QwenUsageRange,
  QwenUsageScope,
  QwenUsageSessionRow,
  QwenUsageSnapshot,
  QwenUsageSummary
} from '../../shared/agent-usage/analytics/qwen-usage-types'
import type { UsageStoreHost } from '../usage/usage-store-host'
import { UsageProviderStoreLifecycle } from '../usage/provider-lifecycle/usage-provider-store-lifecycle'
import {
  scanQwenUsageFilesViaWorker,
  splitUsageCacheFileViaWorker
} from '../usage/scan-worker/usage-scan-worker-spawn'
import {
  filterUsageDaily,
  filterUsageSessions
} from '../usage/reporting/range-query/usage-scope-filters'
import { getDefaultQwenUsageState, normalizeQwenUsageState } from './persisted-state-normalization'
import {
  buildQwenUsageBreakdownRows,
  buildQwenUsageDailyPoints,
  buildQwenUsageRecentSessions,
  buildQwenUsageSummary
} from './snapshot-rollups'
import type { QwenUsageDailyAggregate, QwenUsagePersistedState, QwenUsageSession } from './types'

export class QwenUsageStore extends UsageProviderStoreLifecycle<
  'processedFiles',
  QwenUsagePersistedState,
  'hasAnyQwenData'
> {
  constructor(host: UsageStoreHost) {
    super(host, {
      logTag: '[qwen-usage]',
      resolveCacheFile: () => join(host.userDataPath, 'orca-qwen-usage.json'),
      createDefaultState: getDefaultQwenUsageState,
      normalizeState: normalizeQwenUsageState,
      sourceKey: 'processedFiles',
      dataPresenceKey: 'hasAnyQwenData',
      scan: async (worktrees, sourceCache) => {
        const qwenHomes = await host.qwenAccountHomes()
        host.signal.throwIfAborted()
        return scanQwenUsageFilesViaWorker(worktrees, sourceCache, qwenHomes)
      },
      splitCacheFile: splitUsageCacheFileViaWorker
    })
  }

  getSnapshot(
    scope: QwenUsageScope,
    range: QwenUsageRange,
    recentSessionLimit = 10
  ): QwenUsageSnapshot {
    const daily = this.getFilteredDaily(scope, range)
    const sessions = this.getFilteredSessions(scope, range)
    return {
      scanState: this.getScanState(),
      summary: buildQwenUsageSummary(scope, range, daily, sessions),
      daily: buildQwenUsageDailyPoints(daily),
      modelBreakdown: buildQwenUsageBreakdownRows('model', scope, daily, sessions),
      projectBreakdown: buildQwenUsageBreakdownRows('project', scope, daily, sessions),
      recentSessions: buildQwenUsageRecentSessions(sessions, recentSessionLimit)
    }
  }

  async getSummary(scope: QwenUsageScope, range: QwenUsageRange): Promise<QwenUsageSummary> {
    await this.refresh(false)
    return this.buildSummary(scope, range)
  }

  async getDaily(scope: QwenUsageScope, range: QwenUsageRange): Promise<QwenUsageDailyPoint[]> {
    await this.refresh(false)
    return buildQwenUsageDailyPoints(this.getFilteredDaily(scope, range))
  }

  async getBreakdown(
    scope: QwenUsageScope,
    range: QwenUsageRange,
    kind: QwenUsageBreakdownKind
  ): Promise<QwenUsageBreakdownRow[]> {
    await this.refresh(false)
    return this.buildBreakdown(scope, range, kind)
  }

  async getRecentSessions(
    scope: QwenUsageScope,
    range: QwenUsageRange,
    limit = 10
  ): Promise<QwenUsageSessionRow[]> {
    await this.refresh(false)
    return buildQwenUsageRecentSessions(this.getFilteredSessions(scope, range), limit)
  }

  private buildSummary(scope: QwenUsageScope, range: QwenUsageRange): QwenUsageSummary {
    return buildQwenUsageSummary(
      scope,
      range,
      this.getFilteredDaily(scope, range),
      this.getFilteredSessions(scope, range)
    )
  }

  private buildBreakdown(
    scope: QwenUsageScope,
    range: QwenUsageRange,
    kind: QwenUsageBreakdownKind
  ): QwenUsageBreakdownRow[] {
    return buildQwenUsageBreakdownRows(
      kind,
      scope,
      this.getFilteredDaily(scope, range),
      this.getFilteredSessions(scope, range)
    )
  }

  private getFilteredDaily(
    scope: QwenUsageScope,
    range: QwenUsageRange
  ): QwenUsageDailyAggregate[] {
    return filterUsageDaily(this.state.dailyAggregates, scope, range)
  }

  private getFilteredSessions(scope: QwenUsageScope, range: QwenUsageRange): QwenUsageSession[] {
    return filterUsageSessions(this.state.sessions, scope, range)
  }
}
