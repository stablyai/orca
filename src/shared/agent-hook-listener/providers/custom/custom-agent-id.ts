import { isTuiAgent } from '../../../agent-launch/catalog/tui-agent-config'

const CUSTOM_AGENT_ID = /^[a-z0-9][a-z0-9-]{0,31}$/

/** Reads the self-declared id of an agent posting to `/hook/custom`; null when invalid. */
export function readCustomAgentId(payload: Record<string, unknown>): string | null {
  const id = payload.agent_id
  if (typeof id !== 'string' || !CUSTOM_AGENT_ID.test(id)) {
    return null
  }
  // Why: built-in agents carry provider-specific behavior a generic route must not impersonate.
  return isTuiAgent(id) || id === 'dsb' || id === 'unknown' ? null : id
}
