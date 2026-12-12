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
      scan: async (worktrees, sourceCache, signal) => {
        const scan = async (wsl: AntigravityWslSources, preview = false) => {
          const result = await scanTokenUsageViaWorker({
            operation: 'scan',
            providerId: 'antigravity',
            worktrees,
            sourceCache,
            userData: host.userDataPath,
            wsl
          })
          signal.throwIfAborted()
          if (preview || result.wslReadFailed) {
            this.state.sessions = result.sessions
            this.state.dailyAggregates = result.dailyAggregates
            // A previous successful scan cannot vouch for this partial snapshot.
            this.state.worktreeFingerprint = null
            if (!preview) {
              throw new Error('Could not read all Antigravity usage in WSL. Refresh to retry.')
            }
          }
          return result
        }
        if (!host.antigravityWslSources) {
          return scan({ confirmed: true, homes: [], readers: [] })
        }
        const wsl = await host.antigravityWslSources(false, signal)
        signal.throwIfAborted()
        const pending = wsl.readers.filter((reader) => reader.pending)
        if (wsl.confirmed && !pending.length) {
          return scan(wsl)
        }
        const waiting = new Set(pending.map((reader) => reader.distro.toLowerCase()))
        const available = await scan(
          {
            confirmed: wsl.confirmed,
            homes: wsl.homes.filter(
              (home) => !waiting.has(parseWslUncPath(home)?.distro.toLowerCase() ?? '')
            ),
            readers: wsl.readers.filter((reader) => !reader.pending)
          },
          true
        )
        signal.throwIfAborted()
        for (const publish of this.partialSnapshotListeners) {
          publish()
        }
        const ready = await host.antigravityWslSources(true, signal)
        signal.throwIfAborted()
        if (!ready.confirmed) {
          throw new Error('Could not confirm running WSL distributions. Refresh to retry.')
        }
        if (!ready.homes.length) {
          return available
        }
        const fallback = new Map(
          pending
            .filter((reader) => reader.executable)
            .map((reader) => [reader.distro.toLowerCase(), reader])
        )
        return scan({
          ...ready,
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
      await Promise.race([super.refresh(force), partial.promise])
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
