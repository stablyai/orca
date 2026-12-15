import type { AntigravityUsagePersistedState } from './types'

const SCHEMA_VERSION = 20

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

function count(value: number) {
  return Number.isSafeInteger(value) && value >= 0
}

function validReport({ sessions, dailyAggregates, scanState }: AntigravityUsagePersistedState) {
  const coverage = scanState?.coverage
  return (
    typeof scanState?.enabled === 'boolean' &&
    (!coverage || (count(coverage.undated) && count(coverage.unavailable))) &&
    Array.isArray(sessions) &&
    sessions.every(
      (row) =>
        row &&
        typeof row.sessionId === 'string' &&
        Number.isFinite(Date.parse(row.firstTimestamp)) &&
        Number.isFinite(Date.parse(row.lastTimestamp)) &&
        [
          row.totalTokens,
          row.totalInputTokens,
          row.totalCachedInputTokens,
          row.totalOutputTokens,
          row.totalReasoningOutputTokens
        ].every(count) &&
        row.totalInputTokens + row.totalOutputTokens === row.totalTokens &&
        count(row.eventCount) &&
        Array.isArray(row.locationBreakdown) &&
        row.locationBreakdown.length > 0 &&
        row.locationBreakdown.every((entry) => typeof entry?.locationKey === 'string') &&
        Array.isArray(row.modelBreakdown) &&
        row.modelBreakdown.length > 0 &&
        row.modelBreakdown.every((entry) => typeof entry?.modelKey === 'string') &&
        Array.isArray(row.locationModelBreakdown) &&
        row.locationModelBreakdown.length > 0 &&
        row.locationModelBreakdown.every(
          (entry) => typeof entry?.locationKey === 'string' && typeof entry?.modelKey === 'string'
        )
    ) &&
    Array.isArray(dailyAggregates) &&
    dailyAggregates.every(
      (row) =>
        row &&
        typeof row.day === 'string' &&
        typeof row.projectLabel === 'string' &&
        [
          row.inputTokens,
          row.cachedInputTokens,
          row.outputTokens,
          row.reasoningOutputTokens,
          row.totalTokens,
          row.eventCount
        ].every(count) &&
        row.cachedInputTokens <= row.inputTokens &&
        row.reasoningOutputTokens <= row.outputTokens &&
        row.inputTokens + row.outputTokens === row.totalTokens
    ) &&
    sessions.reduce((n, row) => n + row.totalTokens, 0) ===
      dailyAggregates.reduce((n, row) => n + row.totalTokens, 0)
  )
}

export function normalizeAntigravityUsageState(
  state: AntigravityUsagePersistedState
): AntigravityUsagePersistedState {
  if (state.schemaVersion !== SCHEMA_VERSION || !validReport(state)) {
    const defaults = getDefaultAntigravityUsageState()
    defaults.scanState.enabled = state.scanState?.enabled === true
    return defaults
  }
  return { ...state, processedFiles: [] }
}
