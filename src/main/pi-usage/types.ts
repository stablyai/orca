import type { UsageDailyAggregate, UsageSession } from '../usage/rollups/usage-rollup-records'

/** Pi prices every response from its own model catalog, so cost rides along as the provider metric. */
export type PiUsageMetric = {
  estimatedCostUsd: number | null
  /** Responses Pi could not price; the summed cost is then a lower bound. */
  unpricedEvents: number
}

export type PiUsageSession = UsageSession<PiUsageMetric>
export type PiUsageDailyAggregate = UsageDailyAggregate<PiUsageMetric>

export type PiUsageProcessedFile = {
  path: string
  mtimeMs: number
  size: number
}

export type PiUsagePersistedFile = PiUsageProcessedFile & {
  sessions: PiUsageSession[]
  dailyAggregates: PiUsageDailyAggregate[]
  /** Prevent forked logs that copied their parent's entries from counting twice. */
  ownedEventKeys: string[]
  /** Reparse deferred files when their event owner disappears. */
  hasDeferredClaims: boolean
  sessionCwd: string | null
  inheritedCwd: string | null
}

export type PiUsagePersistedState = {
  schemaVersion: number
  worktreeFingerprint: string | null
  processedFiles: PiUsagePersistedFile[]
  sessions: PiUsageSession[]
  dailyAggregates: PiUsageDailyAggregate[]
  scanState: {
    enabled: boolean
    lastScanStartedAt: number | null
    lastScanCompletedAt: number | null
    lastScanError: string | null
  }
}

export type PiUsageParsedEvent = {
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
  estimatedCostUsd: number | null
}

export type PiUsageAttributedEvent = PiUsageParsedEvent & {
  day: string
  projectKey: string
  projectLabel: string
  repoId: string | null
  worktreeId: string | null
}
