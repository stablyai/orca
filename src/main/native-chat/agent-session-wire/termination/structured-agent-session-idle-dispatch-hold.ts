import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../host/structured-agent-session-host-types'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'

/** Whether open dispatch work keeps an idle agent process running. */
export function idleStopHeldByDispatch(
  deps: Pick<StructuredAgentSessionHostDeps, 'hasOpenDispatch' | 'isDispatchPaused'>,
  record: Pick<AgentSessionRecord, 'sessionId' | 'location' | 'conversationCommand'> | null,
  session: Pick<StructuredAgentSessionHostSession, 'lastProviderTurnCommit'> | undefined
): boolean {
  return (
    !!record &&
    !!deps.hasOpenDispatch?.(record, session?.lastProviderTurnCommit) &&
    !deps.isDispatchPaused?.(record)
  )
}
