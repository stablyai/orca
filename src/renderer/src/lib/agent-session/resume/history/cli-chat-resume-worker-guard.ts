import { translate } from '@/i18n/i18n'
import type { AppState } from '@/store/types'
import { hasUnsettledOrchestrationDispatch } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentSessionRefusalReference } from '../../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { toHostSessionPaneKey } from '../../../../../../shared/workspace-layout/terminal-surface-id'

type GuardedPane = { tabId: string; paneKey: string; executionHostId: string }

function paneHasUnsettledWorkerDispatch(
  state: AppState,
  { paneKey, executionHostId }: Pick<GuardedPane, 'paneKey' | 'executionHostId'>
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

/** Closing the tab stops every bound pane, so another pane's open worker task blocks a close. */
export function siblingPaneHasUnsettledWorkerDispatch(
  state: AppState,
  { tabId, paneKey, executionHostId }: GuardedPane
): boolean {
  const bindings = state.terminalLayoutsByTabId?.[tabId]?.ptyIdsByLeafId
  if (!bindings) {
    return false
  }
  for (const leafId in bindings) {
    if (!Object.hasOwn(bindings, leafId) || !bindings[leafId]) {
      continue
    }
    const candidate = makePaneKey(tabId, leafId)
    if (
      candidate !== paneKey &&
      paneHasUnsettledWorkerDispatch(state, { paneKey: candidate, executionHostId })
    ) {
      return true
    }
  }
  return false
}

/** Whether continuing is already known to be refused. An agent that quit leaves its tab open, so a
 *  sibling worker rules the action out only while this pane's agent is known to run. */
export function workerDispatchHidesChatResume(state: AppState, pane: GuardedPane): boolean {
  if (paneHasUnsettledWorkerDispatch(state, pane)) {
    return true
  }
  const row = state.agentStatusByPaneKey?.get(pane.paneKey)
  const agentRuns =
    !!row &&
    row.restoredUnconfirmed !== true &&
    state.paneForegroundAgentByPaneKey?.[pane.paneKey]?.shellForeground !== true
  return agentRuns && siblingPaneHasUnsettledWorkerDispatch(state, pane)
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
