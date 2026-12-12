import type { AntigravityUsagePersistedState } from './types'

const SCHEMA_VERSION = 10

export function getDefaultAntigravityUsageState(): AntigravityUsagePersistedState {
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

export function normalizeAntigravityUsageState(
  state: AntigravityUsagePersistedState
): AntigravityUsagePersistedState {
  // Rescan incompatible caches while preserving the user's opt-in.
  if (state.schemaVersion !== SCHEMA_VERSION) {
    const defaults = getDefaultAntigravityUsageState()
    return {
      ...defaults,
      scanState: { ...defaults.scanState, enabled: state.scanState?.enabled ?? false }
    }
  }
  return {
    ...state,
    processedFiles: [],
    sessions: state.sessions ?? [],
    dailyAggregates: state.dailyAggregates ?? []
  }
}
