import { QWEN_USAGE_SCHEMA_VERSION } from './qwen-usage-provider'
import { normalizeQwenUsagePersistedFiles } from './persisted-file-normalization'
import type { QwenUsagePersistedState } from './types'

export function getDefaultQwenUsageState(): QwenUsagePersistedState {
  return {
    schemaVersion: QWEN_USAGE_SCHEMA_VERSION,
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

export function normalizeQwenUsageState(state: QwenUsagePersistedState): QwenUsagePersistedState {
  // Rescan incompatible caches while preserving the user's opt-in.
  if (state.schemaVersion !== QWEN_USAGE_SCHEMA_VERSION) {
    const defaults = getDefaultQwenUsageState()
    return {
      ...defaults,
      scanState: { ...defaults.scanState, enabled: state.scanState?.enabled ?? false }
    }
  }
  return {
    ...state,
    processedFiles: normalizeQwenUsagePersistedFiles(state.processedFiles),
    sessions: state.sessions ?? [],
    dailyAggregates: state.dailyAggregates ?? []
  }
}
