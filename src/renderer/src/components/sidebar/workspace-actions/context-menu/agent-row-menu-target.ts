import { createContext, useContext } from 'react'
import type { AppState } from '@/store/types'
import type { DashboardAgentRow } from '@/components/dashboard/rows/dashboard-agent-row'
import type { TabReference } from '@/components/tab-bar/pane-actions/tab-reference'
import type { NativeChatTabSession } from '@/components/tab-bar/session-actions/tab-session-history-switch'
import { getStructuredAgentSessionTabsByPaneKey } from '@/components/native-chat/session/status/structured-agent-session-tabs'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'

/** The agent row a workspace card's menu opened on; the row reports it while its contextmenu bubbles. */
export type AgentRowMenuTarget = {
  /** The contextmenu event the row saw, so the menu ignores a report from an earlier open. */
  event: Event
  element: HTMLElement
  agent: DashboardAgentRow
  /** Same activation as clicking the row. */
  open: () => void
}

/** Stable per card, so opening a menu never re-renders its agent rows. */
export const AgentRowMenuTargetContext = createContext<
  ((target: AgentRowMenuTarget) => void) | null
>(null)

/** Inside a workspace card, an agent row takes focus (so Shift+F10 reaches it) and reports itself to the menu. */
export function useAgentRowMenuTrigger(
  agent: DashboardAgentRow,
  open: () => void,
  sendTargetStatus: string | undefined
): Pick<React.HTMLAttributes<HTMLElement>, 'tabIndex' | 'onContextMenu'> | undefined {
  const report = useContext(AgentRowMenuTargetContext)
  // Send-target picking owns the rows' clicks; the plain workspace menu stays.
  if (!report || sendTargetStatus !== undefined) {
    return undefined
  }
  return {
    tabIndex: 0,
    onContextMenu: (event) =>
      report({ event: event.nativeEvent, element: event.currentTarget, agent, open })
  }
}

export type AgentRowMenuTab = {
  reference: TabReference
  /** Set only for a chat this computer runs, the one case that can continue in a local terminal. */
  localChat: { tab: { id: string; worktreeId: string }; nativeChat: NativeChatTabSession } | null
}

/** The tab behind an agent row, or null when the row has no tab of its own (a sub-agent) or it is gone. */
export function resolveAgentRowMenuTab(
  state: AppState,
  worktreeId: string,
  agent: Pick<DashboardAgentRow, 'paneKey' | 'rowSource'> & { tab: { id: string } }
): AgentRowMenuTab | null {
  if (agent.rowSource === 'subagent') {
    return null
  }
  const chat = getStructuredAgentSessionTabsByPaneKey(state.unifiedTabsByWorktree).get(
    agent.paneKey
  )
  if (chat?.worktreeId === worktreeId) {
    const local = structuredAgentSessionOwnerForTab(state, chat) === LOCAL_EXECUTION_HOST_ID
    return {
      reference: { unifiedTabId: chat.id, kind: 'chat', orcaSessionId: chat.entityId },
      localChat: local
        ? {
            tab: { id: chat.id, worktreeId },
            nativeChat: { sessionId: chat.entityId, agent: chat.agentSessionAgent }
          }
        : null
    }
  }
  const terminal = state.unifiedTabsByWorktree[worktreeId]?.find(
    (tab) => tab.contentType === 'terminal' && tab.entityId === agent.tab.id
  )
  return terminal
    ? {
        reference: { unifiedTabId: terminal.id, kind: 'terminal', terminalTabId: agent.tab.id },
        localChat: null
      }
    : null
}
