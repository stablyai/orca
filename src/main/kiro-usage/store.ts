import { join } from 'node:path'
import type {
  KiroUsageBreakdownKind,
  KiroUsageRange,
  KiroUsageRow,
  KiroUsageScope,
  KiroUsageSnapshot
} from '#shared/agent-usage/analytics/kiro-usage-types'
import type { UsageStoreHost } from '../usage/usage-store-host'
import { UsageProviderStoreLifecycle } from '../usage/provider-lifecycle/usage-provider-store-lifecycle'
import { getUsageRangeCutoff } from '../usage/reporting/range-query/usage-calendar-range'
import {
  scanKiroUsageFilesViaWorker,
  splitUsageCacheFileViaWorker
} from '../usage/scan-worker/usage-scan-worker-spawn'
import type { KiroUsageDay, KiroUsageSession } from './types'

type State = {
  schemaVersion: number
  worktreeFingerprint: string | null
  processedFiles: never[]
  sessions: KiroUsageSession[]
  dailyAggregates: KiroUsageDay[]
  scanState: Omit<KiroUsageSnapshot['scanState'], 'isScanning' | 'hasAnyKiroData'>
}

function initialState(enabled = false): State {
  return {
    schemaVersion: 1,
    worktreeFingerprint: null,
    processedFiles: [],
    sessions: [],
    dailyAggregates: [],
    scanState: { enabled, lastScanStartedAt: null, lastScanCompletedAt: null, lastScanError: null }
  }
}

function groupBy(rows: KiroUsageDay[], field: 'day' | 'model' | 'projectKey' | 'sessionId') {
  const groups = new Map<string, { row: KiroUsageRow; sessions: Set<string> }>()
  for (const item of rows) {
    const key = item[field]
    const label = field === 'projectKey' ? item.projectLabel : key
    let group = groups.get(key)
    if (!group) {
      group = { row: { key, label, sessions: 0, credits: null }, sessions: new Set() }
      groups.set(key, group)
    }
    group.sessions.add(item.sessionId)
    group.row.sessions = group.sessions.size
    if (item.credits !== null) {
      group.row.credits = (group.row.credits ?? 0) + item.credits
    }
  }
  return [...groups.values()].map((group) => group.row)
}

function byCredits(a: KiroUsageRow, b: KiroUsageRow) {
  return (b.credits ?? -1) - (a.credits ?? -1) || a.label.localeCompare(b.label)
}

export class KiroUsageStore extends UsageProviderStoreLifecycle<
  'processedFiles',
  State,
  'hasAnyKiroData'
> {
  constructor(host: UsageStoreHost) {
    super(host, {
      logTag: '[kiro-usage]',
      resolveCacheFile: () => join(host.userDataPath, 'orca-kiro-usage.json'),
      createDefaultState: initialState,
      normalizeState: (state) =>
        state.schemaVersion === 1 &&
        Array.isArray(state.sessions) &&
        Array.isArray(state.dailyAggregates)
          ? state
          : initialState(state.scanState.enabled),
      sourceKey: 'processedFiles',
      dataPresenceKey: 'hasAnyKiroData',
      scan: scanKiroUsageFilesViaWorker,
      splitCacheFile: splitUsageCacheFileViaWorker
    })
  }

  getSnapshot(scope: KiroUsageScope, range: KiroUsageRange, limit = 10): KiroUsageSnapshot {
    const cutoff = getUsageRangeCutoff(range)
    const rows = this.state.dailyAggregates.filter(
      (row) => (scope === 'all' || row.inOrca) && (!cutoff || row.day >= cutoff)
    )
    const sessions = groupBy(rows, 'sessionId')
    const last = new Map(
      this.state.sessions.map((session) => [session.sessionId, session.lastActiveAt])
    )
    const credits = rows.reduce<number | null>(
      (total, row) => (row.credits === null ? total : (total ?? 0) + row.credits),
      null
    )
    return {
      scanState: this.getScanState(),
      summary: { scope, range, credits, sessions: sessions.length },
      daily: groupBy(rows, 'day'),
      modelBreakdown: groupBy(rows, 'model').sort(byCredits),
      projectBreakdown: groupBy(rows, 'projectKey').sort(byCredits),
      recentSessions: sessions
        .sort((a, b) => (last.get(b.key) ?? '').localeCompare(last.get(a.key) ?? ''))
        .slice(0, limit)
    }
  }

  async getSummary(scope: KiroUsageScope, range: KiroUsageRange) {
    await this.refresh(false)
    return this.getSnapshot(scope, range).summary
  }

  async getDaily(scope: KiroUsageScope, range: KiroUsageRange) {
    await this.refresh(false)
    return this.getSnapshot(scope, range).daily
  }

  async getBreakdown(scope: KiroUsageScope, range: KiroUsageRange, kind: KiroUsageBreakdownKind) {
    await this.refresh(false)
    const snapshot = this.getSnapshot(scope, range)
    return kind === 'model' ? snapshot.modelBreakdown : snapshot.projectBreakdown
  }

  async getRecentSessions(scope: KiroUsageScope, range: KiroUsageRange, limit = 10) {
    await this.refresh(false)
    return this.getSnapshot(scope, range, limit).recentSessions
  }
}
