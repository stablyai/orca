import { COPILOT_USAGE_SCHEMA_VERSION } from './copilot-usage-provider'
import type { CopilotUsagePersistedState } from './types'

export function getDefaultCopilotUsageState(): CopilotUsagePersistedState {
  return {
    schemaVersion: COPILOT_USAGE_SCHEMA_VERSION,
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

export function normalizeCopilotUsageState(
  state: CopilotUsagePersistedState
): CopilotUsagePersistedState {
  // Rescan incompatible caches while preserving the user's opt-in.
  if (state.schemaVersion !== COPILOT_USAGE_SCHEMA_VERSION) {
    const defaults = getDefaultCopilotUsageState()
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
