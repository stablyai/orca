import { translate } from '@/i18n/i18n'
import type { AppState } from '@/store/types'
import { hasUnsettledOrchestrationDispatch } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentSessionRefusalReference } from '../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { toHostSessionPaneKey } from '../../../../../shared/workspace-layout/terminal-surface-id'

/** Continuing closes every bound pane in the tab, so any active worker pane blocks it. */
export function tabHasUnsettledWorkerDispatch(
  state: AppState,
  tabId: string,
  paneKey: string,
  executionHostId: string
): boolean {
  const isLocal = executionHostId === LOCAL_EXECUTION_HOST_ID
  const remoteHostContexts = isLocal
    ? undefined
    : state.remoteAgentOrchestrationByHost?.[executionHostId]
  const paneHasUnsettled = (candidate: string): boolean => {
    const runtimeContext = isLocal
      ? state.runtimeAgentOrchestrationByPaneKey?.[candidate]
      : (remoteHostContexts?.[toHostSessionPaneKey(candidate)] ?? remoteHostContexts?.[candidate])
    if (hasUnsettledOrchestrationDispatch(runtimeContext)) {
      return true
    }
    const rowOrchestration = state.agentStatusByPaneKey?.get(candidate)?.orchestration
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
  if (paneHasUnsettled(paneKey)) {
    return true
  }
  const bindings = state.terminalLayoutsByTabId?.[tabId]?.ptyIdsByLeafId
  if (!bindings) {
    return false
  }
  for (const leafId in bindings) {
    if (!Object.hasOwn(bindings, leafId) || !bindings[leafId]) {
      continue
    }
    const candidate = makePaneKey(tabId, leafId)
    if (candidate !== paneKey && paneHasUnsettled(candidate)) {
      return true
    }
  }
  return false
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
