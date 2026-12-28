import { claudeTokenDays } from '../usage/reporting/token-usage/agent-token-usage'
import { join } from 'node:path'
import type {
  ClaudeUsageBreakdownKind,
  ClaudeUsageBreakdownRow,
  ClaudeUsageDailyPoint,
  ClaudeUsageRange,
  ClaudeUsageScope,
  ClaudeUsageSessionRow,
  ClaudeUsageSnapshot,
  ClaudeUsageSummary
} from '../../shared/agent-usage/analytics/claude-usage-types'
import type { AutomationRunUsage } from '../../shared/automations/history/automation-run'
import type { AutomationUsageInput } from '../../shared/backend/backend-service-contract'
import type { UsageStoreHost } from '../usage/usage-store-host'
import type { ClaudeUsagePersistedState } from './types'
import type { UsageTodayTotals } from '../usage/provider-lifecycle/usage-provider-store-contract'
import { formatLocalDay } from '../usage/reporting/range-query/usage-calendar-range'
import { dailyRowsOn } from '../usage/reporting/range-query/usage-scope-filters'
import {
  scanClaudeUsageFilesViaWorker,
  splitUsageCacheFileViaWorker
} from '../usage/scan-worker/usage-scan-worker-spawn'
import { UsageProviderStoreLifecycle } from '../usage/provider-lifecycle/usage-provider-store-lifecycle'
import {
  buildBreakdown,
  buildDaily,
  buildSummary,
  priceClaudeDailyRows
} from './claude-usage-report-aggregation'
import { totalClaudeTokens } from './claude-billable-tokens'
import { buildRecentSessions } from './claude-usage-session-rows'
import { resolveAutomationRunUsage } from './claude-usage-automation-attribution'
import { queryBotUsage } from '../usage/reporting/bot-usage-query'
import { validSessionDailyProjection } from '../usage/reporting/session-daily-projection'
import type { BotUsageQueryInput } from '../../shared/agent-usage/analytics/bot-usage'
import {
  parseClaudeUsageReport,
  readClaudeUsageReportFile,
  serializeClaudeUsageReport
} from './persisted-usage-report'

// Pre-v6 totals lack stable fork ownership or the 1-hour cache-write split and must be rescanned.
// v7 stores protected column checkpoints on the worker and a separately protected report.
const SCHEMA_VERSION = 7

function getDefaultState(): ClaudeUsagePersistedState {
  return {
    schemaVersion: SCHEMA_VERSION,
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

function normalizePersistedState(state: ClaudeUsagePersistedState): ClaudeUsagePersistedState {
  if (state.schemaVersion === 6 || state.schemaVersion === SCHEMA_VERSION) {
    return {
      ...state,
      sessionDaily: validSessionDailyProjection(
        state.sessionDaily,
        'claude',
        state.sessions,
        state.dailyAggregates,
        state.scanState
      )
    }
  }
  // Scanner changes invalidate totals, but preserving enabled keeps existing tracking on.
  const defaults = getDefaultState()
  return {
    ...defaults,
    scanState: {
      ...defaults.scanState,
      enabled: state.scanState.enabled ?? defaults.scanState.enabled
    }
  }
}

export class ClaudeUsageStore extends UsageProviderStoreLifecycle<
  'processedFiles',
  ClaudeUsagePersistedState,
  'hasAnyClaudeData'
> {
  constructor(host: UsageStoreHost) {
    super(host, {
      tokenUsage: {
        provider: 'claude',
        selectDays: (state) => claudeTokenDays(state.dailyAggregates)
      },
      logTag: '[claude-usage]',
      resolveCacheFile: () => join(host.userDataPath, 'orca-claude-usage.json'),
      createDefaultState: getDefaultState,
      normalizeState: normalizePersistedState,
      parseReport: parseClaudeUsageReport,
      readFallbackCache: readClaudeUsageReportFile,
      serializeReport: serializeClaudeUsageReport,
      providerId: 'claude',
      sourceKey: 'processedFiles',
      dataPresenceKey: 'hasAnyClaudeData',
      scan: async (worktrees, sourceCache) => {
        const profileDirs = await host.claudeProfileDirs()
        host.signal.throwIfAborted()
        return scanClaudeUsageFilesViaWorker(worktrees, sourceCache, profileDirs)
      },
      splitCacheFile: splitUsageCacheFileViaWorker
    })
  }

  getSnapshot(
    scope: ClaudeUsageScope,
    range: ClaudeUsageRange,
    recentSessionLimit = 10
  ): ClaudeUsageSnapshot {
    return {
      scanState: this.getScanState(),
      summary: buildSummary(this.state, scope, range),
      daily: buildDaily(this.state, scope, range),
      modelBreakdown: buildBreakdown(this.state, scope, range, 'model'),
      projectBreakdown: buildBreakdown(this.state, scope, range, 'project'),
      recentSessions: buildRecentSessions(this.state, scope, range, recentSessionLimit)
    }
  }

  async getBotUsage(query: BotUsageQueryInput) {
    const state = await this.readStateWithoutMigrating()
    return queryBotUsage(
      'claude',
      state.dailyAggregates,
      this.getScanState(state),
      query,
      state.sessionDaily
    )
  }

  async getSummary(scope: ClaudeUsageScope, range: ClaudeUsageRange): Promise<ClaudeUsageSummary> {
    await this.refresh(false)
    return buildSummary(this.state, scope, range)
  }

  /** Today's spend for the status bar: reads only today's day-sorted rows, never sessions. */
  async getTodayTotals(): Promise<UsageTodayTotals | null> {
    await this.refresh(false)
    // Tracking may turn off while the refresh scan runs.
    if (!this.state.scanState.enabled) {
      return null
    }
    const day = formatLocalDay(new Date())
    const rows = dailyRowsOn(this.state.dailyAggregates, day)
    let tokens = 0
    for (const row of rows) {
      tokens += totalClaudeTokens(row)
    }
    return { day, tokens, ...priceClaudeDailyRows(rows) }
  }

  async getDaily(
    scope: ClaudeUsageScope,
    range: ClaudeUsageRange
  ): Promise<ClaudeUsageDailyPoint[]> {
    await this.refresh(false)
    return buildDaily(this.state, scope, range)
  }

  async getBreakdown(
    scope: ClaudeUsageScope,
    range: ClaudeUsageRange,
    kind: ClaudeUsageBreakdownKind
  ): Promise<ClaudeUsageBreakdownRow[]> {
    await this.refresh(false)
    return buildBreakdown(this.state, scope, range, kind)
  }

  async getRecentSessions(
    scope: ClaudeUsageScope,
    range: ClaudeUsageRange,
    limit = 12
  ): Promise<ClaudeUsageSessionRow[]> {
    await this.refresh(false)
    return buildRecentSessions(this.state, scope, range, limit)
  }

  async getAutomationRunUsage(input: AutomationUsageInput): Promise<AutomationRunUsage> {
    await this.whenLoaded()
    return resolveAutomationRunUsage(
      input,
      {
        getState: () => this.state,
        refresh: (force) => this.refresh(force),
        isScanning: () => this.getScanState().isScanning
      },
      { signal: this.host.signal }
    )
  }
}
