import type {
  UsageDailyAggregate,
  UsageLocationBreakdown,
  UsageLocationModelBreakdown,
  UsageModelBreakdown,
  UsageSession
} from '../usage/rollups/usage-rollup-records'

// API-equivalent USD is computed at snapshot time from public model list prices, not from nano_aiu.
export type CopilotUsageMetric = {
  cacheWriteTokens: number
  /** Subsets of the matching totals for requests billed at long-context list rates. */
  longContextInputTokens: number
  longContextCachedInputTokens: number
  longContextCacheWriteTokens: number
  longContextOutputTokens: number
}

export type CopilotUsageLocationBreakdown = UsageLocationBreakdown<CopilotUsageMetric>
export type CopilotUsageModelBreakdown = UsageModelBreakdown<CopilotUsageMetric>
export type CopilotUsageLocationModelBreakdown = UsageLocationModelBreakdown<CopilotUsageMetric>
export type CopilotUsageSession = UsageSession<CopilotUsageMetric>
export type CopilotUsageDailyAggregate = UsageDailyAggregate<CopilotUsageMetric>

export type CopilotUsageProcessedDatabase = {
  path: string
  /** Database and WAL file identity + size + times; null (no stable identity) never reuses. */
  fingerprint: string | null
}

export type CopilotUsagePersistedDatabase = CopilotUsageProcessedDatabase & {
  sessions: CopilotUsageSession[]
  dailyAggregates: CopilotUsageDailyAggregate[]
  ownedEventKeys: string[]
  hasDeferredClaims: boolean
}

export type CopilotUsagePersistedState = {
  schemaVersion: number
  worktreeFingerprint: string | null
  processedDatabases: CopilotUsagePersistedDatabase[]
  sessions: CopilotUsageSession[]
  dailyAggregates: CopilotUsageDailyAggregate[]
  scanState: {
    enabled: boolean
    lastScanStartedAt: number | null
    lastScanCompletedAt: number | null
    lastScanError: string | null
  }
}

/** Only allowlisted numeric/identifier columns; optional columns read as NULL when absent. */
export type CopilotUsageRow = {
  id: number
  session_id: string
  event_id: string | null
  model: string | null
  copilot_usage_model: string | null
  input_tokens: number | null
  output_tokens: number | null
  cache_read_tokens: number | null
  cache_write_tokens: number | null
  reasoning_tokens: number | null
  created_at: string | null
  cwd: string | null
}

export type CopilotUsageParsedEvent = {
  sessionId: string
  timestamp: string
  eventKey: string
  model: string | null
  cwd: string | null
  inputTokens: number
  cachedInputTokens: number
  cacheWriteTokens: number
  outputTokens: number
  reasoningOutputTokens: number
  totalTokens: number
  longContextInputTokens: number
  longContextCachedInputTokens: number
  longContextCacheWriteTokens: number
  longContextOutputTokens: number
}

export type CopilotUsageAttributedEvent = CopilotUsageParsedEvent & {
  day: string
  projectKey: string
  projectLabel: string
  repoId: string | null
  worktreeId: string | null
}
