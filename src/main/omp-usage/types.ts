import type {
  UsageDailyAggregate,
  UsageLocationBreakdown,
  UsageLocationModelBreakdown,
  UsageModelBreakdown,
  UsageSession
} from '../usage/rollups/usage-rollup-records'

/** OMP records each call's USD cost; null means no record in the rollup carried one. */
export type OmpUsageMetric = {
  estimatedCostUsd: number | null
  cacheWriteInputTokens: number
  /** Calls without a recorded cost, so a known subtotal can be flagged as partial. */
  unpricedEventCount: number
}

export type OmpUsageLocationBreakdown = UsageLocationBreakdown<OmpUsageMetric>
export type OmpUsageModelBreakdown = UsageModelBreakdown<OmpUsageMetric>
export type OmpUsageLocationModelBreakdown = UsageLocationModelBreakdown<OmpUsageMetric>
export type OmpUsageSession = UsageSession<OmpUsageMetric>
export type OmpUsageDailyAggregate = UsageDailyAggregate<OmpUsageMetric>

export type OmpUsageProcessedFile = {
  path: string
  mtimeMs: number
  size: number
}

export type OmpUsagePersistedFile = OmpUsageProcessedFile & {
  sessions: OmpUsageSession[]
  dailyAggregates: OmpUsageDailyAggregate[]
  /** Prevent records copied by a fork from counting in multiple transcripts. */
  ownedEventKeys: string[]
  /** Reparse deferred files when their event owner disappears. */
  hasDeferredClaims: boolean
}

export type OmpUsagePersistedState = {
  schemaVersion: number
  worktreeFingerprint: string | null
  processedFiles: OmpUsagePersistedFile[]
  sessions: OmpUsageSession[]
  dailyAggregates: OmpUsageDailyAggregate[]
  scanState: {
    enabled: boolean
    lastScanStartedAt: number | null
    lastScanCompletedAt: number | null
    lastScanError: string | null
  }
}

export type OmpUsageParsedEvent = {
  sessionId: string
  timestamp: string
  eventKey: string
  model: string | null
  cwd: string | null
  estimatedCostUsd: number | null
  inputTokens: number
  cachedInputTokens: number
  cacheWriteInputTokens: number
  outputTokens: number
  reasoningOutputTokens: number
  totalTokens: number
}

export type OmpUsageAttributedEvent = OmpUsageParsedEvent & {
  day: string
  projectKey: string
  projectLabel: string
  repoId: string | null
  worktreeId: string | null
}
