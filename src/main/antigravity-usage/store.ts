import { dirname, join } from 'node:path'
import { antigravityChatBrainDir } from '../antigravity/chat/antigravity-chat-home'
import { antigravitySessionSlotRoots } from '../antigravity/sessions/antigravity-session-slot-lookup'
import type {
  AntigravityUsageBreakdownKind,
  AntigravityUsageRange,
  AntigravityUsageScope,
  AntigravityUsageSnapshot,
  AntigravityUsageSummary
} from '../../shared/agent-usage/analytics/antigravity-usage-types'
import type { UsageStoreHost } from '../usage/usage-store-host'
import { UsageProviderStoreLifecycle } from '../usage/provider-lifecycle/usage-provider-store-lifecycle'
import {
  scanAntigravityUsageFilesViaWorker,
  splitAntigravityUsageCacheFileViaWorker
} from '../usage/scan-worker/usage-scan-worker-spawn'
import {
  filterUsageDaily,
  filterUsageSessions
} from '../usage/reporting/range-query/usage-scope-filters'
import { buildScopedUsageRecentSessions } from '../usage/rollups/scoped-recent-session-rows'
import {
  buildMuseUsageBreakdownRows,
  buildMuseUsageDailyPoints,
  buildMuseUsageSummary
} from '../muse-usage/snapshot-rollups'
import type {
  AntigravityUsageDailyAggregate,
  AntigravityUsagePersistedState,
  AntigravityUsageSession
} from './types'

export const ANTIGRAVITY_USAGE_SCHEMA_VERSION = 1

function createDefaultState(): AntigravityUsagePersistedState {
  return {
    schemaVersion: ANTIGRAVITY_USAGE_SCHEMA_VERSION,
    worktreeFingerprint: null,
    processedFiles: [],
    sessions: [],
    dailyAggregates: [],
    scanState: {
      enabled: false,
      lastScanStartedAt: null,
      lastScanCompletedAt: null,
      lastScanError: null
    }
  }
}

function normalizeState(state: AntigravityUsagePersistedState): AntigravityUsagePersistedState {
  if (state.schemaVersion !== ANTIGRAVITY_USAGE_SCHEMA_VERSION) {
    const defaults = createDefaultState()
    // Rescan incompatible caches while preserving the user's opt-in.
    return {
      ...defaults,
      scanState: { ...defaults.scanState, enabled: state.scanState?.enabled ?? false }
    }
  }
  return {
    ...state,
    processedFiles: state.processedFiles ?? [],
    sessions: state.sessions ?? [],
    dailyAggregates: state.dailyAggregates ?? []
  }
}

export class AntigravityUsageStore extends UsageProviderStoreLifecycle<
  'processedFiles',
  AntigravityUsagePersistedState,
  'hasAnyAntigravityData'
> {
  constructor(host: UsageStoreHost) {
    super(host, {
      logTag: '[antigravity-usage]',
      resolveCacheFile: () => join(host.userDataPath, 'orca-antigravity-usage.json'),
      createDefaultState,
      normalizeState,
      sourceKey: 'processedFiles',
      dataPresenceKey: 'hasAnyAntigravityData',
      scan: (worktrees, sourceCache) =>
        scanAntigravityUsageFilesViaWorker(worktrees, sourceCache, {
          homes: [dirname(antigravityChatBrainDir(host.userDataPath))],
          slotRoots: antigravitySessionSlotRoots(host.userDataPath)
        }),
      splitCacheFile: splitAntigravityUsageCacheFileViaWorker
    })
  }

  getSnapshot(
    scope: AntigravityUsageScope,
    range: AntigravityUsageRange,
    recentSessionLimit = 10
  ): AntigravityUsageSnapshot {
    const [daily, sessions] = this.filtered(scope, range)
    return {
      scanState: this.getScanState(),
      summary: this.buildSummary(scope, range),
      daily: buildMuseUsageDailyPoints(daily),
      modelBreakdown: buildMuseUsageBreakdownRows('model', scope, daily, sessions),
      projectBreakdown: buildMuseUsageBreakdownRows('project', scope, daily, sessions),
      recentSessions: buildScopedUsageRecentSessions(scope, sessions, recentSessionLimit)
    }
  }

  async getSummary(
    scope: AntigravityUsageScope,
    range: AntigravityUsageRange
  ): Promise<AntigravityUsageSummary> {
    await this.refresh(false)
    return this.buildSummary(scope, range)
  }

  async getDaily(scope: AntigravityUsageScope, range: AntigravityUsageRange) {
    await this.refresh(false)
    return buildMuseUsageDailyPoints(this.filtered(scope, range)[0])
  }

  async getBreakdown(
    scope: AntigravityUsageScope,
    range: AntigravityUsageRange,
    kind: AntigravityUsageBreakdownKind
  ) {
    await this.refresh(false)
    return buildMuseUsageBreakdownRows(kind, scope, ...this.filtered(scope, range))
  }

  async getRecentSessions(scope: AntigravityUsageScope, range: AntigravityUsageRange, limit = 10) {
    await this.refresh(false)
    return buildScopedUsageRecentSessions(scope, this.filtered(scope, range)[1], limit)
  }

  private buildSummary(
    scope: AntigravityUsageScope,
    range: AntigravityUsageRange
  ): AntigravityUsageSummary {
    const { hasAnyMuseData, ...summary } = buildMuseUsageSummary(
      scope,
      range,
      ...this.filtered(scope, range)
    )
    return { ...summary, hasAnyAntigravityData: hasAnyMuseData }
  }

  private filtered(
    scope: AntigravityUsageScope,
    range: AntigravityUsageRange
  ): [AntigravityUsageDailyAggregate[], AntigravityUsageSession[]] {
    return [
      filterUsageDaily(this.state.dailyAggregates, scope, range),
      filterUsageSessions(this.state.sessions, scope, range)
    ]
  }
}
