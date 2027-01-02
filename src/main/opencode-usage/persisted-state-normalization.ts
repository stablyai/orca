import type { OpenCodeUsagePersistedState } from './types'
import {
  normalizeDailyAggregateCost,
  normalizeOpenCodeUsagePersistedDatabases,
  normalizeSessionCost
} from './persisted-database-normalization'

// Invalidate older caches: merge migrated rows per column, normalize input, preserve cache writes,
// fall back to the latest assistant model for sessions without session.model, date usage by message,
// count history copied into forks of legacy databases once.
// Version 11 also tracks unpriced events in daily subtotals.
const SCHEMA_VERSION = 11

export function getDefaultState(): OpenCodeUsagePersistedState {
  return {
    schemaVersion: SCHEMA_VERSION,
    worktreeFingerprint: null,
    processedDatabases: [],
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

export function normalizePersistedState(
  state: OpenCodeUsagePersistedState
): OpenCodeUsagePersistedState {
  if (state.schemaVersion === 8 || state.schemaVersion === 9 || state.schemaVersion === 10) {
    // Keep the last readable report until a scan succeeds. Old reports cannot establish
    // whether every event in a subtotal was priced. Never reuse its source aggregates.
    return {
      ...state,
      // Force a rebuild without discarding the last successful scan time used by the status bar.
      worktreeFingerprint: null,
      processedDatabases: [],
      sessions: state.sessions.map(normalizeSessionCost),
      dailyAggregates: state.dailyAggregates.map((row) => ({
        ...normalizeDailyAggregateCost(row),
        hasUnpricedEvents: row.totalTokens > 0
      }))
    }
  }
  if (state.schemaVersion !== SCHEMA_VERSION) {
    const defaults = getDefaultState()
    return {
      ...defaults,
      scanState: { ...defaults.scanState, enabled: state.scanState?.enabled ?? false }
    }
  }
  return {
    ...state,
    processedDatabases: normalizeOpenCodeUsagePersistedDatabases(state.processedDatabases),
    sessions: state.sessions.map(normalizeSessionCost),
    dailyAggregates: state.dailyAggregates.map(normalizeDailyAggregateCost)
  }
}
