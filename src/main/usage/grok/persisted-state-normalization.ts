import { getUsageTimeZoneKey } from '../reporting/range-query/usage-calendar-range'
import { GROK_USAGE_SCHEMA_VERSION } from './grok-usage-provider'
import { validGrokTotals } from '../../grok-usage/persisted-file-normalization'
import type { GrokUsagePersistedState } from './types'

export function getDefaultGrokUsageState(): GrokUsagePersistedState {
  return {
    schemaVersion: GROK_USAGE_SCHEMA_VERSION,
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

export function normalizeGrokUsageState(state: GrokUsagePersistedState): GrokUsagePersistedState {
  if (
    state.schemaVersion !== GROK_USAGE_SCHEMA_VERSION ||
    state.timeZone !== getUsageTimeZoneKey() ||
    typeof state.scanState.enabled !== 'boolean' ||
    !Array.isArray(state.sessions) ||
    !Array.isArray(state.dailyAggregates) ||
    !state.dailyAggregates.every(
      (row) =>
        validGrokTotals(row) && typeof row.day === 'string' && Number.isSafeInteger(row.eventCount)
    ) ||
    !state.sessions.every(
      (session) =>
        session &&
        typeof session.lastTimestamp === 'string' &&
        Array.isArray(session.locationBreakdown) &&
        session.locationBreakdown.every(validGrokTotals) &&
        Array.isArray(session.locationModelBreakdown) &&
        session.locationModelBreakdown.every(validGrokTotals)
    )
  ) {
    const defaults = getDefaultGrokUsageState()
    defaults.scanState.enabled = state.scanState.enabled === true
    return defaults
  }
  return state
}
