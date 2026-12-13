import type {
  UsageDailyAggregate,
  UsageLocationBreakdown,
  UsageLocationModelBreakdown,
  UsageModelBreakdown,
  UsageSession
} from '../usage/rollups/usage-rollup-records'

import type { VibeRates } from './model-pricing'
import type { VibeCostEstimate } from '../../shared/agent-usage/analytics/mistral-vibe-usage-types'
export type MistralVibeUsageMetric = VibeCostEstimate & { estimatedCostUsd: number }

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
  processedFiles: VibeSessionRollup[]
  sessions: MistralVibeUsageSession[]
  dailyAggregates: MistralVibeUsageDailyAggregate[]
  scanState: {
    enabled: boolean
    lastScanStartedAt: number | null
    lastScanCompletedAt: number | null
    lastScanError: string | null
  }
}

export type VibeSessionRollup = {
  id: string
  fingerprint: string
  sessions: MistralVibeUsageSession[]
  dailyAggregates: MistralVibeUsageDailyAggregate[]
  integrity: string
  ledgerHomes?: string[]
  readingRoster?: string
  readingHomes?: string[]
  readingSources?: VibeReadingSource[]
  timeZone?: string
  recoverySources?: Record<string, string>
  recoveryReading?: { event: MistralVibeUsageParsedEvent; startedAt: string; turns: number }
  cursor?: { source: string; rowid: number; hash: string; token: string }
  mtimeMs?: number
}

export type VibeReadingSource = {
  home: string
  path?: string
  reading: NonNullable<VibeSessionRollup['recoveryReading']>
  lastConfiguredRates?: VibeRates
}

export type VibeLedgerBatch = {
  userData: string
  home: string
  openedAt: number
  events: (VibeLedgerEvent & { token: string; receivedAt: number })[]
  heads: [string, string][]
}

export type MistralVibeUsageParsedEvent = {
  /** Attached on the scan worker after source selection. */
  rates?: VibeRates | null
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

export type VibeLedgerEvent = MistralVibeUsageParsedEvent & {
  turnId: string
  previousCounts: NonNullable<MistralVibeUsageParsedEvent['previousCounts']>
}

export type MistralVibeUsageAttributedEvent = MistralVibeUsageParsedEvent & {
  day: string
  projectKey: string
  projectLabel: string
  repoId: string | null
  worktreeId: string | null
}
