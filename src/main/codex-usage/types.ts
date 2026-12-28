import type { CodexUsageRawUsage } from './codex-usage-token-delta'
import type { SessionDailyProjection } from '../usage/reporting/session-daily-projection'

/** Store long-context subsets as counts so pricing changes can reprice history without rescanning. */
export type CodexLongContextTokens = {
  longContextInputTokens: number
  longContextCachedInputTokens: number
  longContextCacheWriteTokens: number
  longContextOutputTokens: number
}

export type CodexUsageProcessedFile = {
  path: string
  mtimeMs: number
  size: number
  /** Absent in older caches; identifies the file that produced this projection. */
  physicalFileId?: string | null
  ctimeMs?: number
}

export type CodexUsageParseResumeState = {
  /** Offset after the last newline; partial trailing rows must be read again. */
  parsedBytes: number
  /** Digest before parsedBytes; headDigest also detects rewrites that preserve this boundary. */
  boundaryDigest: string
  /** Detects leading-record rewrites that preserve the boundary window. */
  headDigest: string
  /** dev:ino or null; inode reuse means this alone cannot detect rotation. */
  physicalFileId: string | null
  sessionId: string
  /** Absent in older caches, like null: the thread's root is unknown. */
  rootSessionId?: string | null
  sessionCwd: string | null
  currentCwd: string | null
  currentModel: string | null
  currentTurnId?: string | null
  currentServiceTier?: string | null
  previousTotals: CodexUsageRawUsage | null
}

export type CodexUsageLocationBreakdown = {
  locationKey: string
  projectLabel: string
  repoId: string | null
  worktreeId: string | null
  eventCount: number
  inputTokens: number
  cachedInputTokens: number
  cacheWriteTokens: number
  outputTokens: number
  reasoningOutputTokens: number
  totalTokens: number
  hasInferredPricing: boolean
} & CodexLongContextTokens

export type CodexUsageModelBreakdown = {
  modelKey: string
  modelLabel: string
  hasInferredPricing: boolean
  eventCount: number
  inputTokens: number
  cachedInputTokens: number
  cacheWriteTokens: number
  outputTokens: number
  reasoningOutputTokens: number
  totalTokens: number
} & CodexLongContextTokens

export type CodexUsageLocationModelBreakdown = {
  locationKey: string
  modelKey: string
  modelLabel: string
  repoId: string | null
  worktreeId: string | null
  eventCount: number
  inputTokens: number
  cachedInputTokens: number
  cacheWriteTokens: number
  outputTokens: number
  reasoningOutputTokens: number
  totalTokens: number
  hasInferredPricing: boolean
} & CodexLongContextTokens

export type CodexUsageSession = {
  sessionId: string
  /** The thread that started this one's tree, itself for a top-level thread; absent or null when unknown. */
  rootSessionId?: string | null
  firstTimestamp: string
  lastTimestamp: string
  primaryModel: string | null
  hasMixedModels: boolean
  primaryProjectLabel: string
  hasMixedLocations: boolean
  primaryWorktreeId: string | null
  primaryRepoId: string | null
  eventCount: number
  totalInputTokens: number
  totalCachedInputTokens: number
  cacheWriteTokens: number
  totalOutputTokens: number
  totalReasoningOutputTokens: number
  totalTokens: number
  hasInferredPricing: boolean
  locationBreakdown: CodexUsageLocationBreakdown[]
  modelBreakdown: CodexUsageModelBreakdown[]
  locationModelBreakdown: CodexUsageLocationModelBreakdown[]
} & CodexLongContextTokens

export type CodexUsageDailyAggregate = {
  sessionId?: string
  day: string
  model: string | null
  projectKey: string
  projectLabel: string
  repoId: string | null
  worktreeId: string | null
  eventCount: number
  inputTokens: number
  cachedInputTokens: number
  cacheWriteTokens: number
  outputTokens: number
  reasoningOutputTokens: number
  totalTokens: number
  hasInferredPricing: boolean
} & CodexLongContextTokens

export type CodexUsagePersistedFile = CodexUsageProcessedFile & {
  sessions: CodexUsageSession[]
  dailyAggregates: CodexUsageDailyAggregate[]
  /** Persisted ownership prevents forked copies from counting the same usage record twice. */
  ownedEventKeys: string[]
  /** Reparse these deferred claims if another file releases their ownership. */
  hasDeferredClaims: boolean
  /** Absent in older caches; null disables parsing from a saved checkpoint. */
  parseResumeState?: CodexUsageParseResumeState | null
}

export type CodexUsagePersistedState = {
  sessionDaily?: SessionDailyProjection
  schemaVersion: number
  worktreeFingerprint: string | null
  processedFiles: CodexUsagePersistedFile[]
  sessions: CodexUsageSession[]
  dailyAggregates: CodexUsageDailyAggregate[]
  scanState: {
    enabled: boolean
    lastScanStartedAt: number | null
    lastScanCompletedAt: number | null
    lastScanError: string | null
  }
}

export type CodexUsageParsedEvent = {
  sessionId: string
  rootSessionId: string | null
  timestamp: string
  /** Timestamp and usage tuples, excluding session IDs that forks rewrite. */
  eventKey: string
  model: string | null
  cwd: string | null
  hasInferredPricing: boolean
  inputTokens: number
  cachedInputTokens: number
  cacheWriteTokens: number
  outputTokens: number
  reasoningOutputTokens: number
  totalTokens: number
} & CodexLongContextTokens

export type CodexUsageAttributedEvent = CodexUsageParsedEvent & {
  day: string
  projectKey: string
  projectLabel: string
  repoId: string | null
  worktreeId: string | null
}
