import type {
  UsageDailyAggregate,
  UsageLocationBreakdown,
  UsageLocationModelBreakdown,
  UsageModelBreakdown,
  UsageSession
} from '../usage/rollups/usage-rollup-records'

// Cost is projected at snapshot/rollup time from DashScope list prices, not persisted per event.
export type QwenUsageMetric = Record<never, never>

export type QwenUsageLocationBreakdown = UsageLocationBreakdown<QwenUsageMetric>
export type QwenUsageModelBreakdown = UsageModelBreakdown<QwenUsageMetric>
export type QwenUsageLocationModelBreakdown = UsageLocationModelBreakdown<QwenUsageMetric>
export type QwenUsageSession = UsageSession<QwenUsageMetric>
export type QwenUsageDailyAggregate = UsageDailyAggregate<QwenUsageMetric>

export type QwenUsageProcessedFile = {
  path: string
  mtimeMs: number
  size: number
  /** BigInt `dev:ino`; null when the filesystem has no stable identity, which disables reuse. */
  fileId: string | null
}

/** Proves a later scan sees the same bytes before resuming past them. */
export type QwenUsageParseCheckpoint = {
  parsedBytes: number
  prefixSha256: string
}

export type QwenUsagePersistedFile = QwenUsageProcessedFile & {
  /** Totals for the events this shard owns (not those owned by an earlier shard). */
  sessions: QwenUsageSession[]
  dailyAggregates: QwenUsageDailyAggregate[]
  /** Every distinct event key read from this shard, owned or not. */
  eventKeys: string[]
  /** Subset of `eventKeys` an earlier shard owned when this projection was built. */
  deferredEventKeys: string[]
  /** Always false: ownership is recomputed every scan, so owner rereads need not cascade. */
  hasDeferredClaims: false
  /** cwd each owned session was attributed with; any change forces a reread. */
  sessionCwds: [sessionId: string, cwd: string | null][]
  parseCheckpoint: QwenUsageParseCheckpoint | null
}

export type QwenUsagePersistedState = {
  schemaVersion: number
  worktreeFingerprint: string | null
  processedFiles: QwenUsagePersistedFile[]
  sessions: QwenUsageSession[]
  dailyAggregates: QwenUsageDailyAggregate[]
  scanState: {
    enabled: boolean
    lastScanStartedAt: number | null
    lastScanCompletedAt: number | null
    lastScanError: string | null
  }
}

export type QwenUsageParsedEvent = {
  sessionId: string
  timestamp: string
  eventKey: string
  hasStableEventId: boolean
  model: string | null
  cwd: string | null
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  reasoningOutputTokens: number
  totalTokens: number
  /** Qwen's calendar day (`localDate`). Null when the row omitted a YYYY-MM-DD value. */
  localDay: string | null
}

export type QwenUsageAttributedEvent = QwenUsageParsedEvent & {
  day: string
  projectKey: string
  projectLabel: string
  repoId: string | null
  worktreeId: string | null
}
