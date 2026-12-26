import type { OpenCodeUsagePersistedState } from './types'
import {
  normalizeDailyAggregateCost,
  normalizeOpenCodeUsagePersistedDatabases,
  normalizeSessionCost
} from './persisted-database-normalization'

// Invalidate older caches: merge migrated rows per column, normalize input, preserve cache writes and
// fall back to the latest assistant model for sessions without session.model.
// Rebuild daily rows so a priced subtotal cannot hide missing event costs.
const SCHEMA_VERSION = 9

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
  if (state.schemaVersion === 8) {
    // Keep the last readable report until a scan succeeds. Version 8 cannot establish
    // whether every event in a subtotal was priced. Never reuse its source aggregates.
    return {
      ...state,
      scanState: { ...state.scanState, lastScanCompletedAt: null },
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
