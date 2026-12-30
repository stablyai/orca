import { isTuiAgent } from '../agent-launch/catalog/tui-agent-config'

const CUSTOM_ACP_AGENT_ID_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/

/** Built-in agent ids cannot be shadowed by user-defined custom ACP connectors. */
export function isReservedCustomAcpAgentId(id: string): boolean {
  const normalized = id.toLowerCase()
  return normalized === 'dsb' || isTuiAgent(normalized)
}

export function isValidCustomAcpAgentId(id: string): boolean {
  return CUSTOM_ACP_AGENT_ID_PATTERN.test(id) && !isReservedCustomAcpAgentId(id)
}
