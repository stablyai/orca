// Switch and ownership projection for one raw MCP config entry.
import { rawOrcaBridgeEntry } from '../../../shared/mcp/agent-mcp-bridge-entry'
import {
  agentMcpConfigEntryDisabled,
  type AgentMcpConfigDialect
} from '../../../shared/mcp/agent-mcp-config-entry'

export type AgentMcpEntryState = {
  disabled: boolean
  listedOff?: true
  keepsEarlierSwitch?: true
  keepsEarlierTransport?: true
  orcaOwned?: true
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * A raw entry's on/off switch and Orca bridge ownership. OpenCode 1 deep-merges its files, so a
 * later entry omitting its own switch or transport keeps the earlier file's.
 */
export function agentMcpEntryState(
  raw: unknown,
  dialect: AgentMcpConfigDialect,
  listedOff = false
): AgentMcpEntryState {
  const entry = isRecord(raw) ? raw : null
  const disabled = listedOff || (entry !== null && agentMcpConfigEntryDisabled(entry, dialect))
  const keepsEarlierSwitch =
    dialect === 'opencode-v1' &&
    !listedOff &&
    entry?.enabled === undefined &&
    entry?.disabled === undefined
  const keepsEarlierTransport =
    dialect === 'opencode-v1' &&
    (entry?.type === undefined || entry?.type === 'local') &&
    entry?.command === undefined &&
    entry?.url === undefined
  const orcaOwned = rawOrcaBridgeEntry(raw, dialect) !== null
  return {
    disabled,
    ...(listedOff ? { listedOff: true as const } : {}),
    ...(keepsEarlierSwitch ? { keepsEarlierSwitch: true as const } : {}),
    ...(keepsEarlierTransport ? { keepsEarlierTransport: true as const } : {}),
    ...(orcaOwned ? { orcaOwned: true as const } : {})
  }
}
