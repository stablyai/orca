import type {
  UsageDailyAggregate,
  UsageLocationBreakdown,
  UsageLocationModelBreakdown,
  UsageModelBreakdown,
  UsageSession
} from '../usage/rollups/usage-rollup-records'
import type { JsonlFileCheckpoint } from '../usage/source-input/jsonl/jsonl-file-checkpoint'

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
}

export type QwenUsagePersistedFile = QwenUsageProcessedFile & {
  sessions: QwenUsageSession[]
  dailyAggregates: QwenUsageDailyAggregate[]
  /** Prevent copied events from counting in multiple logs. */
  ownedEventKeys: string[]
  /** Reparse deferred files when their event owner disappears. */
  hasDeferredClaims: boolean
  sessionCwd: string | null
  inheritedCwd: string | null
  /** Resume incremental scans of append-only monthly shards. */
  parseCheckpoint?: JsonlFileCheckpoint | null
  /** Sessions that lacked cwd at parse time; reparse when the index learns them. */
  unresolvedSessionIds?: string[]
  /** Fingerprint of attribution sources used for this projection. */
  cwdIndexFingerprint?: string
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
