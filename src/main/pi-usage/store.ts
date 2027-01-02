import { join } from 'node:path'
import type {
  PiUsageBreakdownKind,
  PiUsageBreakdownRow,
  PiUsageDailyPoint,
  PiUsageRange,
  PiUsageScope,
  PiUsageSessionRow,
  PiUsageSnapshot,
  PiUsageSummary
} from '#shared/agent-usage/analytics/pi-usage-types'
import { formatLocalDay } from '../usage/reporting/range-query/usage-calendar-range'
import type { UsageStoreHost } from '../usage/usage-store-host'
import { UsageProviderStoreLifecycle } from '../usage/provider-lifecycle/usage-provider-store-lifecycle'
import type { UsageTodayTotals } from '../usage/provider-lifecycle/usage-provider-store-contract'
import { splitUsageCacheFileViaWorker } from '../usage/scan-worker/usage-scan-worker-spawn'
import {
  dailyRowsOn,
  filterUsageDaily,
  filterUsageSessions
} from '../usage/reporting/range-query/usage-scope-filters'
import { piUsageProvider } from './pi-usage-provider'
import { getDefaultPiUsageState, normalizePiUsageState } from './persisted-state-normalization'
import {
  addPiUsageCost,
  buildPiUsageBreakdownRows,
  buildPiUsageDailyPoints,
  buildPiUsageSummary
} from './snapshot-rollups'
import { buildScopedUsageRecentSessions } from '../usage/rollups/scoped-recent-session-rows'
import type { PiUsageDailyAggregate, PiUsagePersistedState, PiUsageSession } from './types'

// Pi appends to a growing log, so spend polls rescan at most hourly.
const TODAY_TOTALS_RESCAN_MS = 60 * 60_000

export class PiUsageStore extends UsageProviderStoreLifecycle<
  'processedFiles',
  PiUsagePersistedState,
  'hasAnyPiData'
> {
  constructor(host: UsageStoreHost) {
    super(host, {
      logTag: '[pi-usage]',
      resolveCacheFile: () => join(host.userDataPath, 'orca-pi-usage.json'),
      createDefaultState: getDefaultPiUsageState,
      normalizeState: normalizePiUsageState,
      sourceKey: 'processedFiles',
      dataPresenceKey: 'hasAnyPiData',
      scan: piUsageProvider.scan,
      splitCacheFile: splitUsageCacheFileViaWorker
    })
  }

  getSnapshot(scope: PiUsageScope, range: PiUsageRange, recentSessionLimit = 10): PiUsageSnapshot {
    const daily = this.getFilteredDaily(scope, range)
    const sessions = this.getFilteredSessions(scope, range)
    return {
      scanState: this.getScanState(),
      summary: buildPiUsageSummary(scope, range, daily, sessions),
      daily: buildPiUsageDailyPoints(daily),
      modelBreakdown: buildPiUsageBreakdownRows('model', scope, daily, sessions),
      projectBreakdown: buildPiUsageBreakdownRows('project', scope, daily, sessions),
      recentSessions: buildScopedUsageRecentSessions(scope, sessions, recentSessionLimit)
    }
  }

  async getSummary(scope: PiUsageScope, range: PiUsageRange): Promise<PiUsageSummary> {
    await this.refresh(false)
    return buildPiUsageSummary(
      scope,
      range,
      this.getFilteredDaily(scope, range),
      this.getFilteredSessions(scope, range)
    )
  }

  /** Today's spend for the status bar: reads only today's day-sorted rows, never sessions. */
  async getTodayTotals(): Promise<UsageTodayTotals | null> {
    await this.whenLoaded()
    const { lastScanCompletedAt } = this.state.scanState
    if (!lastScanCompletedAt || Date.now() - lastScanCompletedAt >= TODAY_TOTALS_RESCAN_MS) {
      await this.refresh(false)
    }
    // Tracking may turn off while the refresh scan runs.
    if (!this.state.scanState.enabled) {
      return null
    }
    const day = formatLocalDay(new Date())
    let tokens = 0
    let estimatedCostUsd: number | null = null
    let unpricedEvents = 0
    for (const row of dailyRowsOn(this.state.dailyAggregates, day)) {
      tokens += row.totalTokens
      estimatedCostUsd = addPiUsageCost(estimatedCostUsd, row.estimatedCostUsd)
      unpricedEvents += row.unpricedEvents
    }
    // Pi prices each response itself; a response it could not price makes the cost a lower bound.
    return { day, tokens, estimatedCostUsd, hasUnpricedModels: unpricedEvents > 0 }
  }

  async getDaily(scope: PiUsageScope, range: PiUsageRange): Promise<PiUsageDailyPoint[]> {
    await this.refresh(false)
    return buildPiUsageDailyPoints(this.getFilteredDaily(scope, range))
  }

  async getBreakdown(
    scope: PiUsageScope,
    range: PiUsageRange,
    kind: PiUsageBreakdownKind
  ): Promise<PiUsageBreakdownRow[]> {
    await this.refresh(false)
    return buildPiUsageBreakdownRows(
      kind,
      scope,
      this.getFilteredDaily(scope, range),
      this.getFilteredSessions(scope, range)
    )
  }

  async getRecentSessions(
    scope: PiUsageScope,
    range: PiUsageRange,
    limit = 10
  ): Promise<PiUsageSessionRow[]> {
    await this.refresh(false)
    return buildScopedUsageRecentSessions(scope, this.getFilteredSessions(scope, range), limit)
  }

  private getFilteredDaily(scope: PiUsageScope, range: PiUsageRange): PiUsageDailyAggregate[] {
    return filterUsageDaily(this.state.dailyAggregates, scope, range)
  }

  private getFilteredSessions(scope: PiUsageScope, range: PiUsageRange): PiUsageSession[] {
    return filterUsageSessions(this.state.sessions, scope, range)
  }
}
