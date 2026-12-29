import {
  isTerminalLeafId,
  makePaneKey
} from '../../../../../shared/workspace-layout/stable-pane-id'
import { agentTypeToIconAgent } from '../../../../../shared/agent-status/presentation/agent-type-icon-agent'
import {
  firstTabAgentExcludingLeaf,
  selectCompletedTabAgentPanes,
  selectLiveTabAgentPanes
} from './tab-agent-status-index'
import type { AcceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { TerminalLayoutSnapshot } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { TerminalAgent } from '../../../../../shared/agent-status/identity/terminal-agent'

export type TabHookAgents = {
  focusedPaneKey: string | null
  focused: TerminalAgent | null
  sibling: TerminalAgent | null
  focusedCompleted: TerminalAgent | null
  siblingCompleted: TerminalAgent | null
}

export function resolveTabHookAgents(
  statuses: AcceptedAgentStatuses,
  layout: TerminalLayoutSnapshot | undefined,
  tabId: string
): TabHookAgents {
  const active = layout?.activeLeafId
  const leaf = active && isTerminalLeafId(active) ? active : undefined
  const live = firstTabAgentExcludingLeaf(selectLiveTabAgentPanes(statuses, tabId), leaf)
  const completed = firstTabAgentExcludingLeaf(selectCompletedTabAgentPanes(statuses, tabId), leaf)
  // Hook events can outlive the layout. Without a focused leaf, any pane on this tab is primary.
  if (!leaf) {
    return {
      focusedPaneKey: null,
      focused: live,
      sibling: null,
      focusedCompleted: completed,
      siblingCompleted: null
    }
  }
  const focusedPaneKey = makePaneKey(tabId, leaf)
  const entry = statuses.get(focusedPaneKey)
  const agent = entry ? agentTypeToIconAgent(entry.agentType) : null
  return {
    focusedPaneKey,
    focused: entry?.state === 'done' ? null : agent,
    sibling: live,
    focusedCompleted: entry?.state === 'done' ? agent : null,
    siblingCompleted: completed
  }
}
