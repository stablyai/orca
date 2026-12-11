import { COPILOT_USAGE_SCHEMA_VERSION } from './copilot-usage-provider'
import { normalizeCopilotUsagePersistedDatabases } from './persisted-database-normalization'
import type { CopilotUsagePersistedState } from './types'

export function getDefaultCopilotUsageState(): CopilotUsagePersistedState {
  return {
    schemaVersion: COPILOT_USAGE_SCHEMA_VERSION,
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

export function normalizeCopilotUsageState(
  state: CopilotUsagePersistedState
): CopilotUsagePersistedState {
  if (state.schemaVersion !== COPILOT_USAGE_SCHEMA_VERSION) {
    const defaults = getDefaultCopilotUsageState()
    return {
      ...defaults,
      scanState: { ...defaults.scanState, enabled: state.scanState?.enabled ?? false }
    }
  }
  return {
    ...state,
    processedDatabases: normalizeCopilotUsagePersistedDatabases(state.processedDatabases)
  }
}
