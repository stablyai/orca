import type { AgentSessionSlashCommand } from '../../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionAdapterControls } from './structured-agent-session-adapter-account'

export type StructuredAgentSessionAdapterCommandControls = StructuredAgentSessionAdapterControls & {
  /** Undefined preserves the client catalog when the provider reports none. */
  readCommands?(sessionId: string): AgentSessionSlashCommand[] | undefined
  /** A menu is about to show the live list: re-read rows the adapter adds itself (MCP skills). Never rejects. */
  refreshCommands?(sessionId: string): Promise<void>
}
