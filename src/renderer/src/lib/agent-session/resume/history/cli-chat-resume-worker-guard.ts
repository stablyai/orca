import { translate } from '@/i18n/i18n'
import type { AppState } from '@/store/types'
import { hasUnsettledOrchestrationDispatch } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentSessionRefusalReference } from '../../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { toHostSessionPaneKey } from '../../../../../../shared/workspace-layout/terminal-surface-id'

/** Whether continuing is already known to be refused: the pane's agent owes a worker task. */
export function workerDispatchHidesChatResume(
  state: AppState,
  { paneKey, executionHostId }: { paneKey: string; executionHostId: string }
): boolean {
  const isLocal = executionHostId === LOCAL_EXECUTION_HOST_ID
  const remoteHostContexts = isLocal
    ? undefined
    : state.remoteAgentOrchestrationByHost?.[executionHostId]
  const runtimeContext = isLocal
    ? state.runtimeAgentOrchestrationByPaneKey?.[paneKey]
    : (remoteHostContexts?.[toHostSessionPaneKey(paneKey)] ?? remoteHostContexts?.[paneKey])
  if (hasUnsettledOrchestrationDispatch(runtimeContext)) {
    return true
  }
  const rowOrchestration = state.agentStatusByPaneKey?.get(paneKey)?.orchestration
  // Settled runtime status overrides only the same Dispatch, never a newer unsettled one on the row.
  if (
    runtimeContext &&
    rowOrchestration &&
    runtimeContext.dispatchId === rowOrchestration.dispatchId
  ) {
    return false
  }
  return hasUnsettledOrchestrationDispatch(rowOrchestration)
}

export function isWorkerTaskOpenRefusal(
  refusal: Pick<AgentSessionRefusalReference, 'code' | 'details'> | null | undefined
): boolean {
  return (
    refusal?.code === 'agent_session_operation_invalid' &&
    refusal.details?.reason === 'workerTaskOpen'
  )
}

export function workerTaskOpenToastMessage(): string {
  return translate(
    'components.native-chat.resumeInNewChat.workerTaskOpen',
    'This terminal still has an open worker task. Try again after that task ends.'
  )
}
