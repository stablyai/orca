import type { AntigravityUsagePersistedState } from './types'

const SCHEMA_VERSION = 11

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

function nullableText(value: string | null) {
  return value === null || typeof value === 'string'
}

function validTotals(
  input: number,
  cached: number,
  output: number,
  reasoning: number,
  total: number
) {
  return (
    [input, cached, output, reasoning, total].every(count) &&
    cached <= input &&
    reasoning <= output &&
    input + output === total
  )
}

function validReport({
  scanState,
  worktreeFingerprint,
  sessions,
  dailyAggregates
}: AntigravityUsagePersistedState) {
  const coverage = scanState?.coverage
  return (
    typeof scanState?.enabled === 'boolean' &&
    [scanState.lastScanStartedAt, scanState.lastScanCompletedAt].every(
      (value) => value === null || (count(value) && Number.isFinite(new Date(value).getTime()))
    ) &&
    nullableText(scanState.lastScanError) &&
    nullableText(worktreeFingerprint) &&
    (coverage === undefined ||
      (coverage && [coverage.logSessions, coverage.conflicts, coverage.undated].every(count))) &&
    Array.isArray(sessions) &&
    Array.isArray(dailyAggregates) &&
    (sessions.length === 0) === (dailyAggregates.length === 0) &&
    sessions.every(
      (row) =>
        typeof row?.sessionId === 'string' &&
        typeof row.firstTimestamp === 'string' &&
        typeof row.lastTimestamp === 'string' &&
        Date.parse(row.firstTimestamp) <= Date.parse(row.lastTimestamp) &&
        typeof row.primaryProjectLabel === 'string' &&
        nullableText(row.primaryModel) &&
        count(row.eventCount) &&
        validTotals(
          row.totalInputTokens,
          row.totalCachedInputTokens,
          row.totalOutputTokens,
          row.totalReasoningOutputTokens,
          row.totalTokens
        ) &&
        Array.isArray(row.locationBreakdown) &&
        row.locationBreakdown.every(
          (entry) => typeof entry?.locationKey === 'string' && nullableText(entry.worktreeId)
        ) &&
        Array.isArray(row.locationModelBreakdown) &&
        row.locationModelBreakdown.every(
          (entry) => typeof entry?.modelKey === 'string' && nullableText(entry.worktreeId)
        )
    ) &&
    dailyAggregates.every(
      (row) =>
        typeof row?.day === 'string' &&
        Number.isFinite(Date.parse(row.day)) &&
        typeof row.projectLabel === 'string' &&
        typeof row.projectKey === 'string' &&
        nullableText(row.model) &&
        nullableText(row.worktreeId) &&
        (row.reasoningIncomplete === undefined || typeof row.reasoningIncomplete === 'boolean') &&
        count(row.eventCount) &&
        validTotals(
          row.inputTokens,
          row.cachedInputTokens,
          row.outputTokens,
          row.reasoningOutputTokens,
          row.totalTokens
        )
    )
  )
}

export function normalizeAntigravityUsageState(
  state: AntigravityUsagePersistedState
): AntigravityUsagePersistedState {
  // Rescan incompatible caches while preserving the user's opt-in.
  if (state.schemaVersion !== SCHEMA_VERSION || !validReport(state)) {
    const defaults = getDefaultAntigravityUsageState()
    return {
      ...defaults,
      scanState: { ...defaults.scanState, enabled: state.scanState?.enabled === true }
    }
  }
  return { ...state, processedFiles: [] }
}
