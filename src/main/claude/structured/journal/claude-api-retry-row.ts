import {
  agentSessionFailureFact,
  providerDiagnostic,
  readProviderRetry
} from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import type { AgentJournalStatusItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { TUI_AGENT_DISPLAY_NAMES } from '../../../../shared/agent-launch/catalog/tui-agent-display-names'

export const CLAUDE_API_RETRY_FRAME_KIND = 'message:system:api_retry'

export function claudeApiRetryRowBody(
  message: Record<string, unknown>,
  options?: { liveRetryShown?: boolean }
): AgentJournalStatusItem {
  const retry = readProviderRetry({
    error: message.error,
    status: message.error_status,
    attempt: message.attempt,
    maxRetries: message.max_retries
  })
  const words = agentSessionFailureWords(
    agentSessionFailureFact('providerRetrying', {
      detail: providerDiagnostic(JSON.stringify(message), 'log'),
      ...(retry ? { retry } : {})
    }),
    { surface: 'row', agentName: TUI_AGENT_DISPLAY_NAMES.claude }
  )
  return {
    kind: 'status',
    tone: 'warning',
    ...words,
    ...(options?.liveRetryShown ? { liveRetryShown: true as const } : {})
  }
}

// Missing or non-increasing attempt numbers start a new retry run.
export function createClaudeApiRetryRuns(): (message: Record<string, unknown>) => number {
  let run = 0
  let lastAttempt: number | null = null
  return (message) => {
    const attempt = typeof message.attempt === 'number' ? message.attempt : null
    if (attempt === null || lastAttempt === null || attempt <= lastAttempt) {
      run += 1
    }
    lastAttempt = attempt
    return run
  }
}
