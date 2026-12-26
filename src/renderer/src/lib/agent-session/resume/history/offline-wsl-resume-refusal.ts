import type { AgentSessionWriteFailure } from '../../../../../../shared/agent-session/failures/agent-session-write-failure'
import { agentSessionRefusalCauseParts } from '../../../../../../shared/agent-session/failures/agent-session-refusal-notice'
import { agentSessionWriteNoticeText } from '@/lib/agent-session/failure-text/agent-session-write-notice-text'

/** Why a conversation can't become a chat in an offline WSL project; null for any other failure. */
export function offlineWslResumeRefusalText(
  failure: AgentSessionWriteFailure | undefined
): string | null {
  return failure?.kind === 'refused' &&
    failure.code === 'agent_session_operation_invalid' &&
    failure.details?.wslOffline
    ? agentSessionWriteNoticeText(agentSessionRefusalCauseParts(failure))
    : null
}
