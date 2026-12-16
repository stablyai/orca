import type { InitializeResponse } from '../acp/generated/acp-protocol.generated'
import { observeAcpForkSupport } from '../acp/capabilities/acp-fork-support'
import { noteCustomAcpAgentInfo } from './custom-acp-agent-name-sync'

/** Everything Orca learns from an agent's `initialize` reply: fork support, and a Custom ACP agent's name. */
export function observeAcpInitialize(agent: string, initialized: InitializeResponse): void {
  observeAcpForkSupport(agent, initialized)
  noteCustomAcpAgentInfo(agent, initialized.agentInfo)
}
