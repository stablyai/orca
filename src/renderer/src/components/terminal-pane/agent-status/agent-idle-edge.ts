import { detectAgentStatusFromTitle } from '../../../../../shared/agent-status/title/agent-title-status'
import { isClaudeAgent } from '../../../../../shared/agent-status/title/agent-title-identity'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentIdleEdgeMeta } from '../../../../../shared/terminal/output/terminal-output-side-effects'

/** Titles time only a Claude pane whose status row does not date its turns. */
export function startsTitlePromptCacheCountdown(
  title: string,
  entry: AgentStatusEntry | undefined
): boolean {
  return !entry?.mainAgent && (isClaudeAgent(title) || entry?.agentType === 'claude')
}

/** The agent settled at rest, not on a prompt; the title decides only for edges from older hosts. */
export function idleEdgeSettledAtRest(title: string, meta: AgentIdleEdgeMeta | undefined): boolean {
  return (meta?.status ?? detectAgentStatusFromTitle(title)) === 'idle'
}
