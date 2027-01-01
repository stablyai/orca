import type {
  ClaudeUsageDailyPoint,
  ClaudeUsageSummary
} from '#shared/agent-usage/analytics/claude-usage-types'
import type {
  CodexUsageDailyPoint,
  CodexUsageSummary
} from '#shared/agent-usage/analytics/codex-usage-types'

export type ClaudeShareData = {
  provider: 'claude'
  summary: ClaudeUsageSummary
  daily: ClaudeUsageDailyPoint[]
}

export type CodexShareData = {
  provider: 'codex'
  summary: CodexUsageSummary
  daily: CodexUsageDailyPoint[]
}
