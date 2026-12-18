import { agentSessionRefusalError } from '../../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionExecutionLocation } from '../../../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentId } from '../../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { isClaudeChatBlockedByProjectPin } from '../../../../../claude-accounts/project-claude-account-chat-block'
import type { OrcaRuntimeService } from '../../../../orca-runtime'

export function refuseClaudeChatInPinnedProject(
  runtime: Pick<OrcaRuntimeService, 'listRepos'>,
  agent: StructuredAgentId,
  location: AgentSessionExecutionLocation
): void {
  if (
    agent === 'claude' &&
    isClaudeChatBlockedByProjectPin({ repos: runtime.listRepos(), ...location })
  ) {
    throw agentSessionRefusalError(
      'agent_session_operation_invalid',
      { reason: 'projectClaudeAccountPinned' },
      "This project is pinned to a Claude account, which chats can't use yet. Open it in a terminal, or set the project's Claude account to Active or Ask in its settings."
    )
  }
}
