import type {
  AgentSessionModPaneEvent,
  AgentSessionModPaneOperation,
  AgentSessionModPaneResult
} from '../../../../shared/agent-session/mod-panes/agent-session-mod-panes'

/** An agent's mod panes (Claude Code's `$.ui.open`), drawn by the chat's panel; reads and presses
 *  never enter the mutation queue. */
export type StructuredAgentSessionModPanes = {
  /** The listener hears the chat's current roster at once, then each change. `reader` is the name
   *  its presses carry: what their handlers ask reaches that listener alone. */
  subscribe(
    sessionId: string,
    listener: (event: AgentSessionModPaneEvent) => void,
    reader?: string | null
  ): () => void
  act(
    sessionId: string,
    operation: AgentSessionModPaneOperation
  ): Promise<AgentSessionModPaneResult>
}

export type StructuredAgentSessionAdapterModPanes = {
  modPanes?: () => StructuredAgentSessionModPanes | undefined
}
