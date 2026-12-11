import { chatPaneKeySessionId } from './agent-session/view/chat-pane-address'
import type { AgentDotState } from './agent-dot-state'
import type { AgentChildRowModel } from './agent-status/presentation/agent-child-row-model'
import { agentVerdictDisplayMark } from './agent-status/lifecycle/agent-main-agent-verdict'
import type {
  AgentStatusEntry,
  AgentWorkingMode
} from './agent-status/contracts/agent-status-types'
import type { AgentRowState } from './agent-status/presentation/agent-row-decay-state'

/** A native chat's completion mark follows its conversation across every tab showing it. */
export function isUnreadChatCompletion(
  paneKey: string,
  state: AgentDotState,
  unread: boolean
): boolean {
  return unread && state === 'done' && chatPaneKeySessionId(paneKey) !== null
}

/** Share row-state mapping across sidebar, dashboard and notes so new states cannot diverge. */
export function agentRowDotState(
  state: AgentRowState,
  workingMode?: AgentWorkingMode
): AgentDotState {
  switch (state) {
    case 'working':
      return workingMode === 'monitoring' ? 'monitoring' : 'working'
    case 'blocked':
    case 'waiting':
    case 'done':
    case 'idle':
    case 'unverifiable':
      return state
  }
  return 'idle'
}

/** Use a child’s own verdict; otherwise prefer main-agent stop/failure, including failure while subagents still work. */
export function agentRowDisplayDotState(agent: {
  state: AgentRowState
  entry: Pick<AgentStatusEntry, 'state' | 'interrupted' | 'mainAgent' | 'workingMode'>
  childRow?: Pick<AgentChildRowModel, 'displayState'>
}): AgentDotState {
  if (agent.childRow) {
    return agent.childRow.displayState
  }
  return (
    agentVerdictDisplayMark(agent.entry) ?? agentRowDotState(agent.state, agent.entry.workingMode)
  )
}
