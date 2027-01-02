import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { useMobileRegisteredAgents } from '../session/native-chat/agent-session/use-mobile-registered-agent'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { POLL_OPTIONS } from './automation-read-tap'
/** True when a listing runs on an agent this build has no name for, so the host's registered-agent read is worth it. */
function automationsReadAgentNames(rows: readonly { automation: { agentId: string } }[]): boolean {
  return rows.some((row) => !isTuiAgent(row.automation.agentId))
}

/** Custom agent names arrive with the listing, not only after a chat page visited this computer first.
 *  `serverHost`: a relayed server may sleep, so its read stays passive like the catalog polls do. */
export function useAutomationsAgentNames(
  client: RpcClient | null,
  rows: readonly { automation: { agentId: string } }[],
  serverHost = false
): void {
  useMobileRegisteredAgents(
    client,
    automationsReadAgentNames(rows),
    serverHost ? POLL_OPTIONS : undefined
  )
}
