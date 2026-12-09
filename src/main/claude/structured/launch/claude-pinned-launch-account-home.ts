import { CLAUDE_STRUCTURED_AGENT } from '../claude-structured-agent-definition'
import {
  agentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { acquiredAgentSessionAccount } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'

/** The home the running Claude agent's launch was pinned to, or null when it followed the host. */
export function pinnedClaudeLaunchAccountHome(
  record: AgentSessionRecord
): AgentSessionAccountHome | null {
  const receipt = acquiredAgentSessionAccount(record)
  const source = receipt?.recipe.source
  if (!receipt || source === undefined || source === 'host') {
    return null
  }
  return agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, receipt.recipe.home)
}

/** Why: answering a pinned agent with the host's selection makes every account check replace it,
 *  and each restart lands on the pin again. The launch's resolved pin is reused, so checks never
 *  re-run `agent.account.resolve`; a changed bot or automation account applies at the next start. */
export async function claudeLaunchAccountHomeHonouringPin(
  record: AgentSessionRecord,
  selected: () => Promise<AgentSessionAccountHome | null>
): Promise<AgentSessionAccountHome | null> {
  return (record.provider === 'claude' ? pinnedClaudeLaunchAccountHome(record) : null) ?? selected()
}
