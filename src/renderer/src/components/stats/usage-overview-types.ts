import type {
  ClaudeUsageDailyPoint,
  ClaudeUsageScanState,
  ClaudeUsageSummary
} from '../../../../shared/agent-usage/analytics/claude-usage-types'
import type {
  CodexUsageDailyPoint,
  CodexUsageScanState,
  CodexUsageSummary
} from '../../../../shared/agent-usage/analytics/codex-usage-types'
import type {
  OpenCodeUsageDailyPoint,
  OpenCodeUsageScanState,
  OpenCodeUsageSummary
} from '../../../../shared/agent-usage/analytics/opencode-usage-types'
import type {
  MuseUsageDailyPoint,
  MuseUsageScanState,
  MuseUsageSummary
} from '../../../../shared/agent-usage/analytics/muse-usage-types'
import type {
  CopilotUsageDailyPoint,
  CopilotUsageScanState,
  CopilotUsageSummary
} from '../../../../shared/agent-usage/analytics/copilot-usage-types'

export type UsageProviderId = 'claude' | 'codex' | 'opencode' | 'muse' | 'copilot'

export type UsageProviderOverview = {
  id: UsageProviderId
  label: string
  enabled: boolean
  isScanning: boolean
  hasData: boolean
  lastScanCompletedAt: number | null
  lastScanError: string | null
  sessions: number
  activityLabel: 'turns' | 'events'
  activityCount: number
  totalTokens: number
  newInputTokens: number
  outputTokens: number
  cacheTokens: number
  reasoningTokens: number
  estimatedCostUsd: number | null
  /** The provider priced some of its tokens but not all, so `estimatedCostUsd` understates the bill. */
  hasPartialCost: boolean
  /** The provider never records USD cost by design, so a null cost is not a missing price. */
  isUnpriced?: boolean
  topModel: string | null
  topProject: string | null
  activeDays: number
}

export type UsageOverviewDailyPoint = {
  day: string
  totalTokens: number
  claudeTokens: number
  codexTokens: number
  openCodeTokens: number
  museTokens: number
  copilotTokens: number
  intensity: 0 | 1 | 2 | 3 | 4
}

export type UsageOverviewModel = {
  providers: UsageProviderOverview[]
  enabledProviderCount: number
  dataProviderCount: number
  hasAnyEnabledProvider: boolean
  hasAnyData: boolean
  totalTokens: number
  newInputTokens: number
  outputTokens: number
  cacheTokens: number
  reasoningTokens: number
  sessions: number
  activityCount: number
  activeDays: number
  estimatedCostUsd: number | null
  hasPartialCost: boolean
  cacheShare: number | null
  daily: UsageOverviewDailyPoint[]
  bestDay: UsageOverviewDailyPoint | null
  lastUpdatedAt: number | null
}

export type UsageOverviewInput = {
  claude: {
    scanState: ClaudeUsageScanState | null
    summary: ClaudeUsageSummary | null
    daily: ClaudeUsageDailyPoint[]
  }
  codex: {
    scanState: CodexUsageScanState | null
    summary: CodexUsageSummary | null
    daily: CodexUsageDailyPoint[]
  }
  opencode: {
    scanState: OpenCodeUsageScanState | null
    summary: OpenCodeUsageSummary | null
    daily: OpenCodeUsageDailyPoint[]
  }
  muse: {
    scanState: MuseUsageScanState | null
    summary: MuseUsageSummary | null
    daily: MuseUsageDailyPoint[]
  }
  copilot: {
    scanState: CopilotUsageScanState | null
    summary: CopilotUsageSummary | null
    daily: CopilotUsageDailyPoint[]
  }
}
