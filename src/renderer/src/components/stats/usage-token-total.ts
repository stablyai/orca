import type { ClaudeUsageDailyPoint } from '#shared/agent-usage/analytics/claude-usage-types'
import type { CodexUsageDailyPoint } from '#shared/agent-usage/analytics/codex-usage-types'

export function getTotalTokens(
  usage: Omit<ClaudeUsageDailyPoint, 'day'> | Pick<CodexUsageDailyPoint, 'totalTokens'>
): number {
  if ('cacheReadTokens' in usage) {
    return usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens
  }
  return usage.totalTokens
}
