import type {
  UsageAttributedEventFields,
  UsageDailyAggregate,
  UsageSession
} from '../usage/rollups/usage-rollup-records'

// Antigravity transcripts carry no prices.
export type AntigravityUsageMetric = Record<never, never>
export type AntigravityUsageSession = UsageSession<AntigravityUsageMetric>
export type AntigravityUsageDailyAggregate = UsageDailyAggregate<AntigravityUsageMetric>
export type AntigravityUsageAttributedEvent = UsageAttributedEventFields

/** Agy homes holding `brain/`, plus parents of per-chat slot homes. */
export type AntigravityUsageRoots = { homes: string[]; slotRoots: string[] }

export type AntigravityUsagePersistedFile = {
  path: string
  mtimeMs: number
  size: number
  /** History or metadata could not be read, so the next scan parses this transcript again. */
  attributionIncomplete?: true
  sessions: AntigravityUsageSession[]
  dailyAggregates: AntigravityUsageDailyAggregate[]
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
