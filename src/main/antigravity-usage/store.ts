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
import { parseWslUncPath } from '../../shared/file-access/wsl-paths'
import type { AntigravityWslSources, UsageStoreHost } from '../usage/usage-store-host'
import { UsageProviderStoreLifecycle } from '../usage/provider-lifecycle/usage-provider-store-lifecycle'
import {
  filterUsageDaily,
  filterUsageSessions
} from '../usage/reporting/range-query/usage-scope-filters'
import {
  scanTokenUsageViaWorker,
  splitUsageCacheFileViaWorker
} from '../usage/scan-worker/usage-scan-worker-spawn'
import {
  getDefaultAntigravityUsageState,
  normalizeAntigravityUsageState
} from './persisted-state-normalization'
import {
  buildTokenUsageBreakdownRows,
  buildTokenUsageDailyPoints,
  buildTokenUsageRecentSessions,
  buildTokenUsageSummary
} from '../usage/rollups/token-usage-projections'
import type {
  AntigravityUsageDailyAggregate,
  AntigravityUsagePersistedState,
  AntigravityUsageSession
} from './types'

export class AntigravityUsageStore extends UsageProviderStoreLifecycle<
  'processedFiles',
  AntigravityUsagePersistedState,
  'hasAnyAntigravityData'
> {
  private readonly partialSnapshotListeners = new Set<() => void>()

  constructor(host: UsageStoreHost) {
    super(host, {
      logTag: '[antigravity-usage]',
      resolveCacheFile: () => join(host.userDataPath, 'orca-antigravity-usage.json'),
      createDefaultState: getDefaultAntigravityUsageState,
      normalizeState: normalizeAntigravityUsageState,
      sourceKey: 'processedFiles',
      dataPresenceKey: 'hasAnyAntigravityData',
      scan: async (worktrees, sourceCache) => {
        const scan = (wsl: AntigravityWslSources) =>
          scanTokenUsageViaWorker({
            operation: 'scan',
            providerId: 'antigravity',
            worktrees,
            sourceCache,
            userData: host.userDataPath,
            wsl
          })
        const wsl = (await host.antigravityWslSources?.()) ?? { homes: [], readers: [] }
        const pending = wsl.readers.filter((reader) => reader.pending)
        if (!pending.length || !host.antigravityWslSources) {
          return scan(wsl)
        }
        const waiting = new Set(
          pending
            .filter((reader) => !reader.executable)
            .map((reader) => reader.distro.toLowerCase())
        )
        const available = await scan({
          homes: wsl.homes.filter(
            (home) => !waiting.has(parseWslUncPath(home)?.distro.toLowerCase() ?? '')
          ),
          readers: wsl.readers
        })
        this.state.sessions = available.sessions
        this.state.dailyAggregates = available.dailyAggregates
        for (const publish of this.partialSnapshotListeners) {
          publish()
        }
        const ready = await host.antigravityWslSources(true)
        host.signal.throwIfAborted()
        if (!this.state.scanState.enabled) {
          return available
        }
        const fallback = new Map(
          pending
            .filter((reader) => reader.executable)
            .map((reader) => [reader.distro.toLowerCase(), reader])
        )
        return scan({
          homes: ready.homes,
          readers: ready.readers.map((reader) =>
            reader.executable ? reader : (fallback.get(reader.distro.toLowerCase()) ?? reader)
          )
        })
      },
      splitCacheFile: splitUsageCacheFileViaWorker
    })
  }

  override async refresh(force = false) {
    const partial = Promise.withResolvers<void>()
    this.partialSnapshotListeners.add(partial.resolve)
    try {
      // The first refresh can publish local totals while the same scan continues in WSL.
      await Promise.race([super.refresh(force || this.getScanState().isScanning), partial.promise])
      return this.getScanState()
    } finally {
      this.partialSnapshotListeners.delete(partial.resolve)
    }
  }

  getSnapshot(
    scope: AntigravityUsageScope,
    range: AntigravityUsageRange,
    recentSessionLimit = 10
  ): AntigravityUsageSnapshot {
    const daily = this.getFilteredDaily(scope, range)
    const sessions = this.getFilteredSessions(scope, range)
    return {
      scanState: this.getScanState(),
      summary: this.buildSummary(scope, range, daily, sessions),
      daily: buildTokenUsageDailyPoints(daily),
      modelBreakdown: buildTokenUsageBreakdownRows('model', scope, daily, sessions),
      projectBreakdown: buildTokenUsageBreakdownRows('project', scope, daily, sessions),
      recentSessions: buildTokenUsageRecentSessions(sessions, recentSessionLimit)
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
    return buildTokenUsageDailyPoints(this.getFilteredDaily(scope, range))
  }

  async getBreakdown(
    scope: AntigravityUsageScope,
    range: AntigravityUsageRange,
    kind: AntigravityUsageBreakdownKind
  ): Promise<AntigravityUsageBreakdownRow[]> {
    await this.refresh(false)
    return this.buildBreakdown(scope, range, kind)
  }

  async getRecentSessions(
    scope: AntigravityUsageScope,
    range: AntigravityUsageRange,
    limit = 10
  ): Promise<AntigravityUsageSessionRow[]> {
    await this.refresh(false)
    return buildTokenUsageRecentSessions(this.getFilteredSessions(scope, range), limit)
  }

  private buildSummary(
    scope: AntigravityUsageScope,
    range: AntigravityUsageRange,
    daily = this.getFilteredDaily(scope, range),
    sessions = this.getFilteredSessions(scope, range)
  ): AntigravityUsageSummary {
    return {
      ...buildTokenUsageSummary(scope, range, daily, sessions, 'key'),
      hasAnyAntigravityData: daily.length > 0 || sessions.length > 0
    }
  }

  private buildBreakdown(
    scope: AntigravityUsageScope,
    range: AntigravityUsageRange,
    kind: AntigravityUsageBreakdownKind
  ): AntigravityUsageBreakdownRow[] {
    return buildTokenUsageBreakdownRows(
      kind,
      scope,
      this.getFilteredDaily(scope, range),
      this.getFilteredSessions(scope, range)
    )
  }

  private getFilteredDaily(
    scope: AntigravityUsageScope,
    range: AntigravityUsageRange
  ): AntigravityUsageDailyAggregate[] {
    return filterUsageDaily(this.state.dailyAggregates, scope, range)
  }

  private getFilteredSessions(
    scope: AntigravityUsageScope,
    range: AntigravityUsageRange
  ): AntigravityUsageSession[] {
    return filterUsageSessions(this.state.sessions, scope, range)
  }
}
