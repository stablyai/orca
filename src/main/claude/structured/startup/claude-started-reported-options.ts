import type { ClaudeSession } from '../claude-structured-session-state'
import { claudeStructuredSessionOptionsFrom } from '../launch/claude-structured-session-options'
import { claudeExecutionObservations } from '../turns/claude-structured-execution-observations'
import type { StructuredAgentSessionProviderOpenResult } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-provider-open-contract'

/** Do not persist display-only effort: that would pin an unchosen default across later starts. */
export function claudeStartedReportedOptions(
  session: ClaudeSession,
  catalog: unknown[]
): Pick<StructuredAgentSessionProviderOpenResult, 'reportedOptions'> {
  const { current } = claudeStructuredSessionOptionsFrom(session, catalog)
  const { model: _projected, ...rest } = current
  const model = claudeExecutionObservations(session).model
  const observed = { ...rest, ...(model ? { model } : {}) }
  if (session.options.has('effort')) {
    return { reportedOptions: observed }
  }
  const { effort: _displayOnly, ...persisted } = observed
  return { reportedOptions: persisted }
}
