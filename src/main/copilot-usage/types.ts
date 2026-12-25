import type { UsageDailyAggregate, UsageSession } from '../usage/rollups/usage-rollup-records'

// Copilot bills in premium requests, not token prices, so rollups carry no cost.
export type CopilotUsageMetric = Record<never, never>

export type CopilotUsageSession = UsageSession<CopilotUsageMetric>
export type CopilotUsageDailyAggregate = UsageDailyAggregate<CopilotUsageMetric>

export type CopilotUsagePersistedFile = {
  path: string
  mtimeMs: number
  size: number
  sessions: CopilotUsageSession[]
  dailyAggregates: CopilotUsageDailyAggregate[]
}

export type CopilotUsagePersistedState = {
  schemaVersion: number
  worktreeFingerprint: string | null
  processedFiles: CopilotUsagePersistedFile[]
  sessions: CopilotUsageSession[]
  dailyAggregates: CopilotUsageDailyAggregate[]
  scanState: {
    enabled: boolean
    lastScanStartedAt: number | null
    lastScanCompletedAt: number | null
    lastScanError: string | null
  }
}

export type CopilotUsageParsedEvent = {
  sessionId: string
  timestamp: string
  model: string | null
  cwd: string | null
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  reasoningOutputTokens: number
  totalTokens: number
}

export type CopilotUsageAttributedEvent = CopilotUsageParsedEvent & {
  day: string
  projectKey: string
  projectLabel: string
  repoId: string | null
  worktreeId: string | null
}
