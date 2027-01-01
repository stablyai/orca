import type { UsageDailyAggregate, UsageSession } from '../usage/rollups/usage-rollup-records'

// Antigravity supplies no prices for rollups.
export type AntigravityUsageMetric = Record<never, never>

export type AntigravityUsageSession = UsageSession<AntigravityUsageMetric>
export type AntigravityUsageDailyAggregate = UsageDailyAggregate<AntigravityUsageMetric>

export type AntigravityUsageProcessedFile = {
  path: string
  mtimeMs: number
  size: number
}

export type AntigravityUsagePersistedFile = AntigravityUsageProcessedFile & {
  sessions: AntigravityUsageSession[]
  dailyAggregates: AntigravityUsageDailyAggregate[]
  /** Prevent duplicate (conversationId, step_index) events from counting across transcript variants or roots. */
  ownedEventKeys: string[]
  /** Reparse deferred files when their event owner disappears. */
  hasDeferredClaims: boolean
  /** Resolved from conversation_summaries.db workspace_uris; reparse if it changes. */
  sessionCwd: string | null
}

export type AntigravityUsagePersistedState = {
  schemaVersion: number
  worktreeFingerprint: string | null
  processedFiles: AntigravityUsagePersistedFile[]
  sessions: AntigravityUsageSession[]
  dailyAggregates: AntigravityUsageDailyAggregate[]
  scanState: {
    enabled: boolean
    lastScanStartedAt: number | null
    lastScanCompletedAt: number | null
    lastScanError: string | null
  }
}

export type AntigravityUsageParsedEvent = {
  sessionId: string
  timestamp: string
  eventKey: string
  model: string | null
  cwd: string | null
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  reasoningOutputTokens: number
  totalTokens: number
}

export type AntigravityUsageAttributedEvent = AntigravityUsageParsedEvent & {
  day: string
  projectKey: string
  projectLabel: string
  repoId: string | null
  worktreeId: string | null
}
