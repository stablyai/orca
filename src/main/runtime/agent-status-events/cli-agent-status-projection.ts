import type { EnrichedAgentHookEventPayload } from '../../agent-hooks/server/server-types'
import { AGENT_STATUS_EVENT_TYPE } from '../../../shared/rpc-contract/events/agent-status-events'
import { worktreeIdentityKey } from '../../../shared/worktree/id'
import { isOwnerFiled } from '../terminal/records/pty-audience'
import type { AgentStatusSubscriptions } from './agent-status-subscriptions'

export function forwardCliAgentStatus(
  runtime: {
    agentStatusEvents: AgentStatusSubscriptions
    getTerminalHandleForPaneKey(paneKey: string): string | null
  },
  event: EnrichedAgentHookEventPayload
): void {
  const { worktreeId, paneKey } = event
  if (
    !runtime.agentStatusEvents.hasListeners ||
    !worktreeId ||
    !isOwnerFiled(worktreeId) ||
    event.restoredUnconfirmed ||
    event.retainedForLiveness ||
    event.programStatusOnly ||
    event.providerSessionOnly ||
    event.identityOnly
  ) {
    return
  }
  const terminalId = runtime.getTerminalHandleForPaneKey(paneKey)
  if (!terminalId) {
    return
  }
  runtime.agentStatusEvents.publish(
    {
      type: AGENT_STATUS_EVENT_TYPE,
      payload: {
        workspaceId: worktreeId,
        terminalId,
        state: event.payload.state,
        receivedAt: event.receivedAt
      }
    },
    worktreeIdentityKey(worktreeId),
    event.connectionId
  )
}
