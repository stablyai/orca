import type { SessionDailyProjection } from '../usage/reporting/session-daily-projection'

export type ClaudeUsageProcessedFile = {
  path: string
  mtimeMs: number
  size: number
  lineCount: number
  physicalFileId?: string | null
  ctimeMs?: number
}

export type ClaudeUsageLocationBreakdown = {
  locationKey: string
  projectLabel: string
  repoId: string | null
  worktreeId: string | null
  turnCount: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  cacheWrite1hTokens: number
  /** Subset from requests over the model's long-context threshold. */
  longContext?: ClaudeUsageTokenTotals
  /** The same tokens split by model; missing when part of them was saved before v5. */
  byModel?: ClaudeUsageModelTokens[]
}

export type ClaudeUsageModelTokens = ClaudeUsageTokenTotals & {
  model: string | null
  longContext?: ClaudeUsageTokenTotals
}

export type ClaudeUsageSession = {
  sessionId: string
  firstTimestamp: string
  lastTimestamp: string
  model: string | null
  lastCwd: string | null
  lastGitBranch: string | null
  primaryWorktreeId: string | null
  primaryRepoId: string | null
  turnCount: number
  totalInputTokens: number
  totalOutputTokens: number
  totalCacheReadTokens: number
  totalCacheWriteTokens: number
  totalCacheWrite1hTokens: number
  locationBreakdown: ClaudeUsageLocationBreakdown[]
}

export type ClaudeUsageDailyAggregate = {
  sessionId?: string
  day: string
  model: string | null
  projectKey: string
  projectLabel: string
  repoId: string | null
  worktreeId: string | null
  turnCount: number
  zeroCacheReadTurnCount: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  cacheWrite1hTokens: number
  /** Subset from requests over the model's long-context threshold. */
  longContext?: ClaudeUsageTokenTotals
}

export type ClaudeUsagePersistedState = {
  sessionDaily?: SessionDailyProjection
  schemaVersion: number
  usageIntegrity?: string
  worktreeFingerprint: string | null
  processedFiles: ClaudeUsagePersistedFile[]
  sessions: ClaudeUsageSession[]
  dailyAggregates: ClaudeUsageDailyAggregate[]
  scanState: {
    enabled: boolean
    lastScanStartedAt: number | null
    lastScanCompletedAt: number | null
    lastScanError: string | null
  }
}

/** [dedupeKey, input, output, cacheRead, cacheWrite, cacheWrite1h] maxima seen on deferred turns. */
export type ClaudeUsageDeferredTokenMax = [string, number, number, number, number, number]

export type ClaudeUsagePersistedFile = ClaudeUsageProcessedFile & {
  sessions: ClaudeUsageSession[]
  dailyAggregates: ClaudeUsageDailyAggregate[]
  /** Exclusive turn ownership across files, using message/request IDs or message-ID/UUID fallbacks. */
  ownedDedupeKeys: string[]
  /** Contains turns claimed by another file; reparse if that owner disappears. */
  hasDeferredClaims: boolean
  /** Highest token counts seen on turns this file deferred to another owner. */
  deferredTokenMaxima?: ClaudeUsageDeferredTokenMax[]
  /** Deferred maxima already applied when projecting a non-checkpointed owner file. */
  appliedDeferredMaxima?: ClaudeUsageDeferredTokenMax[]
  /** Set on mid-scan checkpoints so interrupted scans still run deferred maxima reconciliation. */
  deferredReconcilePending?: boolean
  parseResumeState?: ClaudeUsageParseResumeState | null
  /** Reparse unless this is current, or v4 and the file is unchanged. */
  projectionVersion?: number
  /** Daily totals and resume checkpoints both contain local calendar days. */
  projectionTimeZone?: string
}

export type ClaudeUsageParsedTurn = {
  sessionId: string
  timestamp: string
  model: string | null
  cwd: string | null
  gitBranch: string | null
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  /** 1-hour-TTL subset of `cacheWriteTokens`; billed at 2x base input. */
  cacheWrite1hTokens: number
}

export type ClaudeUsageAttributedTurn = ClaudeUsageParsedTurn & {
  day: string
  projectKey: string
  projectLabel: string
  repoId: string | null
  worktreeId: string | null
}
import type { JsonlFileCheckpoint } from '../usage/source-input/jsonl/jsonl-file-checkpoint'

export type ClaudeUsageTokenTotals = Pick<
  ClaudeUsageParsedTurn,
  'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens' | 'cacheWrite1hTokens'
>

export type ClaudeUsageTurnProjection = {
  sessionId: string
  day: string
  model: string | null
  projectKey: string
}

export type ClaudeUsageTokenMaxima = [
  inputTokens: number,
  outputTokens: number,
  cacheReadTokens: number,
  cacheWriteTokens: number,
  cacheWrite1hTokens: number,
  projectionIndex: number | null
]

export type ClaudeUsageParseResumeState = JsonlFileCheckpoint & {
  lineCount: number
  ownedTokenMaxima: ClaudeUsageTokenMaxima[]
  projections: ClaudeUsageTurnProjection[]
  encounterOrder: { sessionId: string; projectKeys: string[] }[]
  projectionIntegrity?: string
}
