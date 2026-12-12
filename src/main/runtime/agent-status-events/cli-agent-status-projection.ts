import type { AgentStatus } from '../../../shared/agent-status/title/agent-title-core'
import type { RuntimePtyWorktreeRecord } from '../terminal/records/runtime-terminal-state-records'
import type { AgentStatusState } from '../../../shared/agent-status/contracts/agent-status-types'
import type { EnrichedAgentHookEventPayload } from '../../agent-hooks/server/server-types'
import { AGENT_STATUS_EVENT_TYPE } from '../../../shared/rpc-contract/events/agent-status-events'
import { isLocalHookConnectionId } from '../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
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
  publishCliTerminalStatus(runtime.agentStatusEvents, {
    worktreeId,
    terminalId,
    state: event.payload.state,
    receivedAt: event.receivedAt,
    connectionId: event.connectionId
  })
}

export function forwardCliTitleStatus(
  subscriptions: AgentStatusSubscriptions,
  pty: RuntimePtyWorktreeRecord,
  status: AgentStatus,
  receivedAt: number,
  readTerminalId: () => string | undefined
): void {
  if (
    !subscriptions.hasListeners ||
    !pty.connected ||
    !pty.worktreeId ||
    pty.worktreeInferredFromCwd ||
    !isOwnerFiled(pty.worktreeId)
  ) {
    return
  }
  publishCliTerminalStatus(subscriptions, {
    worktreeId: pty.worktreeId,
    terminalId: readTerminalId(),
    state: status === 'permission' ? 'blocked' : status === 'idle' ? 'waiting' : 'working',
    receivedAt,
    connectionId: pty.connectionId
  })
}

function publishCliTerminalStatus(
  subscriptions: AgentStatusSubscriptions,
  {
    worktreeId,
    terminalId,
    state,
    receivedAt,
    connectionId
  }: {
    worktreeId: string
    terminalId: string | undefined
    state: AgentStatusState
    receivedAt: number
    connectionId: string | null
  }
): void {
  subscriptions.publish(
    {
      type: AGENT_STATUS_EVENT_TYPE,
      payload: { workspaceId: worktreeId, ...(terminalId && { terminalId }), state, receivedAt }
    },
    worktreeIdentityKey(worktreeId),
    isLocalHookConnectionId(connectionId) ? null : connectionId
  )
}
