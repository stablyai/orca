import type {
  AgentCompletionCoordinatorOptions,
  AgentCompletionStatusSnapshot
} from './agent-completion-coordinator-types'

/** The banner title for a hook status: its agent, else the pane's current row's agent. The pane
 *  key is a last resort, since a host restatement can omit the agent and a raw key is no label. */
export function hookCompletionTitle(
  options: Pick<AgentCompletionCoordinatorOptions, 'paneKey' | 'readCurrentAgentStatus'>,
  payload: AgentCompletionStatusSnapshot
): string {
  return payload.agentType ?? options.readCurrentAgentStatus?.()?.agentType ?? options.paneKey
}
