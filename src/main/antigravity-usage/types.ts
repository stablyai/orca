import type {
  UsageDailyAggregate,
  UsageLocationBreakdown,
  UsageLocationModelBreakdown,
  UsageModelBreakdown,
  UsageSession
} from '../usage/rollups/usage-rollup-records'

export type AntigravityUsageMetric = {
  cacheWriteInputTokens: number
  longContextInputTokens: number
  longContextCachedInputTokens: number
  longContextCacheWriteInputTokens: number
  longContextOutputTokens: number
}

export type AntigravityUsageLocationBreakdown = UsageLocationBreakdown<AntigravityUsageMetric>
export type AntigravityUsageModelBreakdown = UsageModelBreakdown<AntigravityUsageMetric>
export type AntigravityUsageLocationModelBreakdown =
  UsageLocationModelBreakdown<AntigravityUsageMetric>
export type AntigravityUsageSession = UsageSession<AntigravityUsageMetric>
export type AntigravityUsageDailyAggregate = UsageDailyAggregate<AntigravityUsageMetric>

export type AntigravityUsageSourceKind = 'db' | 'transcript'

export type AntigravityUsageProcessedFile = {
  path: string
  kind: AntigravityUsageSourceKind
  conversationId: string
  mtimeMs: number
  size: number
  /** WAL fingerprint so live SQLite appends invalidate the cache before checkpointing. */
  walMtimeMs: number | null
  walSize: number | null
}

export type AntigravityUsagePersistedFile = AntigravityUsageProcessedFile & {
  sessions: AntigravityUsageSession[]
  dailyAggregates: AntigravityUsageDailyAggregate[]
  /** Resolved workspace directory captured at parse time; changes trigger re-attribution. */
  resolvedCwd: string | null
  /** Root session ID when this file belonged to a subagent; changes trigger re-attribution. */
  rootSessionId: string
  /** Numeric modelId -> concrete model name learned from this DB. */
  learnedModels: [number, string][]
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
  model: string | null
  cwd: string | null
  inputTokens: number
  cachedInputTokens: number
  cacheWriteInputTokens: number
  outputTokens: number
  reasoningOutputTokens: number
  totalTokens: number
  longContextInputTokens: number
  longContextCachedInputTokens: number
  longContextCacheWriteInputTokens: number
  longContextOutputTokens: number
}

export type AntigravityUsageAttributedEvent = AntigravityUsageParsedEvent & {
  day: string
  projectKey: string
  projectLabel: string
  repoId: string | null
  worktreeId: string | null
}
