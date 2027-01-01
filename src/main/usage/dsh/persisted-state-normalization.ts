import { DSH_USAGE_SCHEMA_VERSION } from './dsh-usage-provider'
import type { DshUsagePersistedState } from './types'

export function getDefaultDshUsageState(): DshUsagePersistedState {
  return {
    schemaVersion: DSH_USAGE_SCHEMA_VERSION,
    worktreeFingerprint: null,
    timeZone: null,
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

function validTotals(
  row:
    | DshUsagePersistedState['dailyAggregates'][number]
    | DshUsagePersistedState['sessions'][number]['locationBreakdown'][number]
): boolean {
  return (
    Number.isSafeInteger(row?.eventCount) &&
    row.eventCount > 0 &&
    (row.worktreeId === null || typeof row.worktreeId === 'string') &&
    [row.inputTokens, row.cachedInputTokens, row.cacheCreationTokens, row.outputTokens].every(
      (n) => Number.isSafeInteger(n) && n >= 0
    ) &&
    row.cachedInputTokens + row.cacheCreationTokens <= row.inputTokens &&
    row.inputTokens + row.outputTokens === row.totalTokens
  )
}

export function normalizeDshUsageState(state: DshUsagePersistedState): DshUsagePersistedState {
  if (
    state.schemaVersion !== DSH_USAGE_SCHEMA_VERSION ||
    typeof state.scanState.enabled !== 'boolean' ||
    (state.scanState.lastScanError !== null && typeof state.scanState.lastScanError !== 'string') ||
    typeof state.timeZone !== 'string' ||
    !Array.isArray(state.sessions) ||
    !Array.isArray(state.dailyAggregates) ||
    !state.sessions.every(
      (s) =>
        typeof s?.sessionId === 'string' &&
        Number.isFinite(Date.parse(s.firstTimestamp)) &&
        Number.isFinite(Date.parse(s.lastTimestamp)) &&
        (s.primaryModel === null || typeof s.primaryModel === 'string') &&
        typeof s.primaryProjectLabel === 'string' &&
        Array.isArray(s.locationBreakdown) &&
        s.locationBreakdown.every(validTotals) &&
        Array.isArray(s.locationModelBreakdown) &&
        s.locationModelBreakdown.every((row) => typeof row?.modelKey === 'string')
    ) ||
    !state.dailyAggregates.every(
      (row) =>
        typeof row?.day === 'string' &&
        typeof row.projectKey === 'string' &&
        typeof row.projectLabel === 'string' &&
        Array.isArray(row.sessionIds) &&
        row.sessionIds.length > 0 &&
        row.sessionIds.every((id) => typeof id === 'string') &&
        (row.model === null || typeof row.model === 'string') &&
        validTotals(row)
    )
  ) {
    const defaults = getDefaultDshUsageState()
    defaults.scanState.enabled = state.scanState.enabled === true
    return defaults
  }
  return state
}
