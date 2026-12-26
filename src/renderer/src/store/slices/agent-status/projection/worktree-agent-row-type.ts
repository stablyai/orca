import type {
  AgentStatusEntry,
  AgentType
} from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { resolveCompatibleAgentTypeForOwner } from '../../../../../../shared/agent-status/title/agent-title-owner'
import { resolveAgentTypeFromTerminalTitle } from '@/lib/workspace/activity/worktree-title-derived-agent-rows'

/** Prefer launch ownership and normalize compatible agent kinds. */
export function resolveRowAgentType(entry: AgentStatusEntry, tab?: TerminalTab | null): AgentType {
  const launchOwner = { ownerIsLaunch: Boolean(tab?.launchAgent) }
  const entryAgentType = resolveCompatibleAgentTypeForOwner(
    entry.agentType,
    tab?.launchAgent,
    launchOwner
  )
  if (entryAgentType && entryAgentType !== 'unknown') {
    return entryAgentType
  }
  return (
    resolveAgentTypeFromTerminalTitle(
      entry.terminalTitle ?? tab?.title,
      tab?.launchAgent,
      launchOwner
    ) ??
    tab?.launchAgent ??
    entryAgentType ??
    'unknown'
  )
}
