import { OMP_USAGE_SCHEMA_VERSION } from './omp-usage-provider'
import { normalizeOmpUsagePersistedFiles } from './persisted-file-normalization'
import type { OmpUsagePersistedState } from './types'

export function getDefaultOmpUsageState(): OmpUsagePersistedState {
  return {
    schemaVersion: OMP_USAGE_SCHEMA_VERSION,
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

export function normalizeOmpUsageState(state: OmpUsagePersistedState): OmpUsagePersistedState {
  // Rescan incompatible caches while preserving the user's opt-in.
  if (state.schemaVersion !== OMP_USAGE_SCHEMA_VERSION) {
    const defaults = getDefaultOmpUsageState()
    return {
      ...defaults,
      scanState: { ...defaults.scanState, enabled: state.scanState?.enabled ?? false }
    }
  }
  return {
    ...state,
    processedFiles: normalizeOmpUsagePersistedFiles(state.processedFiles),
    sessions: state.sessions ?? [],
    dailyAggregates: state.dailyAggregates ?? []
  }
}
