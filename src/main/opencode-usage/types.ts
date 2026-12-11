export type OpenCodeUsageProcessedDatabase = {
  path: string
  mtimeMs: number
  size: number
  /** Null when the -wal is missing or empty; absent on caches written before WAL tracking. */
  walMtimeMs?: number | null
  walSize?: number | null
  /** File identity: mtime+size alone miss a same-size restore, so it is reread; absent = reread once. */
  dev?: number | null
  ino?: number | null
  ctimeMs?: number | null
}

export type OpenCodeUsageLocationBreakdown = {
  locationKey: string
  projectLabel: string
  repoId: string | null
  worktreeId: string | null
  eventCount: number
  inputTokens: number
  cachedInputTokens: number
  cacheWriteInputTokens?: number
  outputTokens: number
  reasoningOutputTokens: number
  totalTokens: number
  estimatedCostUsd: number | null
}

export type OpenCodeUsageModelBreakdown = {
  modelKey: string
  modelLabel: string
  estimatedCostUsd: number | null
  eventCount: number
  inputTokens: number
  cachedInputTokens: number
  cacheWriteInputTokens?: number
  outputTokens: number
  reasoningOutputTokens: number
  totalTokens: number
}

export type OpenCodeUsageLocationModelBreakdown = {
  locationKey: string
  modelKey: string
  modelLabel: string
  repoId: string | null
  worktreeId: string | null
  eventCount: number
  inputTokens: number
  cachedInputTokens: number
  cacheWriteInputTokens?: number
  outputTokens: number
  reasoningOutputTokens: number
  totalTokens: number
  estimatedCostUsd: number | null
}

export type OpenCodeUsageSession = {
  sessionId: string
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
  cacheWriteInputTokens?: number
  totalOutputTokens: number
  totalReasoningOutputTokens: number
  totalTokens: number
  estimatedCostUsd: number | null
  locationBreakdown: OpenCodeUsageLocationBreakdown[]
  modelBreakdown: OpenCodeUsageModelBreakdown[]
  locationModelBreakdown: OpenCodeUsageLocationModelBreakdown[]
}

export type OpenCodeUsageDailyAggregate = {
  day: string
  model: string | null
  projectKey: string
  projectLabel: string
  repoId: string | null
  worktreeId: string | null
  eventCount: number
  inputTokens: number
  cachedInputTokens: number
  cacheWriteInputTokens?: number
  outputTokens: number
  reasoningOutputTokens: number
  totalTokens: number
  estimatedCostUsd: number | null
}

export type OpenCodeUsagePersistedDatabase = OpenCodeUsageProcessedDatabase & {
  sessions: OpenCodeUsageSession[]
  dailyAggregates: OpenCodeUsageDailyAggregate[]
  /** Persist ownership so sibling backups cannot double-count sessions across scans. */
  ownedSessionIds: string[]
  /** Only databases with deferred claims need reparse when an owner disappears. */
  hasDeferredClaims: boolean
}

export type OpenCodeUsagePersistedState = {
  schemaVersion: number
  worktreeFingerprint: string | null
  processedDatabases: OpenCodeUsagePersistedDatabase[]
  sessions: OpenCodeUsageSession[]
  dailyAggregates: OpenCodeUsageDailyAggregate[]
  scanState: {
    enabled: boolean
    lastScanStartedAt: number | null
    lastScanCompletedAt: number | null
    lastScanError: string | null
  }
}

export type OpenCodeUsageParsedEvent = {
  sessionId: string
  timestamp: string
  model: string | null
  cwd: string | null
  estimatedCostUsd: number | null
  inputTokens: number
  cachedInputTokens: number
  cacheWriteInputTokens?: number
  outputTokens: number
  reasoningOutputTokens: number
  totalTokens: number
}

export type OpenCodeUsageAttributedEvent = OpenCodeUsageParsedEvent & {
  day: string
  projectKey: string
  projectLabel: string
  repoId: string | null
  worktreeId: string | null
}
