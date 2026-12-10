import type {
  UsageDailyAggregate,
  UsageLocationBreakdown,
  UsageLocationModelBreakdown,
  UsageModelBreakdown,
  UsageSession
} from '../usage/rollups/usage-rollup-records'

// MistralVibe supplies no prices for rollups.
export type MistralVibeUsageMetric = Record<never, never>

export type MistralVibeUsageLocationBreakdown = UsageLocationBreakdown<MistralVibeUsageMetric>
export type MistralVibeUsageModelBreakdown = UsageModelBreakdown<MistralVibeUsageMetric>
export type MistralVibeUsageLocationModelBreakdown =
  UsageLocationModelBreakdown<MistralVibeUsageMetric>
export type MistralVibeUsageSession = UsageSession<MistralVibeUsageMetric>
export type MistralVibeUsageDailyAggregate = UsageDailyAggregate<MistralVibeUsageMetric>

export type MistralVibeUsagePersistedFile = {
  path: string
  fingerprint: string
  event: (MistralVibeUsageParsedEvent & { turnId: string }) | null
}

export type MistralVibeUsagePersistedState = {
  schemaVersion: number
  worktreeFingerprint: string | null
  processedFiles: MistralVibeUsagePersistedFile[]
  sessions: MistralVibeUsageSession[]
  dailyAggregates: MistralVibeUsageDailyAggregate[]
  scanState: {
    enabled: boolean
    lastScanStartedAt: number | null
    lastScanCompletedAt: number | null
    lastScanError: string | null
  }
}

export type MistralVibeUsageParsedEvent = {
  previousEventHash?: string
  previousCounts?: { inputTokens: number; outputTokens: number; cachedInputTokens: number }
  turnId?: string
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
}

export type MistralVibeUsageAttributedEvent = MistralVibeUsageParsedEvent & {
  day: string
  projectKey: string
  projectLabel: string
  repoId: string | null
  worktreeId: string | null
}
