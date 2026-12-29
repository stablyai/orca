import { isTuiAgent } from '../../../agent-launch/catalog/tui-agent-config'
import type { AgentHookSource } from '../../transport/agent-hook-relay'

const CUSTOM_AGENT_ID = /^[a-z0-9][a-z0-9-]{0,31}$/

/** Reads the self-declared id of an agent posting to `/hook/custom`; null when invalid. */
export function readCustomAgentId(payload: Record<string, unknown>): string | null {
  // Why: not `agent_id`, which Claude-compatible hooks already use to mark subagent events.
  const id = payload.custom_agent_id
  if (typeof id !== 'string' || !CUSTOM_AGENT_ID.test(id)) {
    return null
  }
  // Why: built-ins carry provider-specific behavior; prototype keys (`constructor`) break agentType map lookups.
  return isTuiAgent(id) ||
    id === 'dsb' ||
    id === 'unknown' ||
    id === 'custom' ||
    id in Object.prototype
    ? null
    : id
}

/** The agentType a source's rows carry; a custom agent's rows carry its declared id, so admission must compare against that. */
export function hookAgentType(source: AgentHookSource, payload: Record<string, unknown>): string {
  return source === 'custom' ? (readCustomAgentId(payload) ?? source) : source
}
