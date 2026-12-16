import type {
  AgentCompletionCoordinatorOptions,
  AgentCompletionStatusSnapshot
} from './agent-completion-coordinator-types'

/** Untyped agent rows read as a generic agent, as main and the workspace card label them. */
export const UNTYPED_AGENT_TITLE = 'Agent'

/** The banner title for a hook status: its agent, else the pane's current row's agent, else a
 *  generic label, since a host restatement can omit the agent and a raw pane key is no label. */
export function hookCompletionTitle(
  options: Pick<AgentCompletionCoordinatorOptions, 'paneKey' | 'readCurrentAgentStatus'>,
  payload: AgentCompletionStatusSnapshot
): string {
  return payload.agentType ?? options.readCurrentAgentStatus?.()?.agentType ?? UNTYPED_AGENT_TITLE
}
