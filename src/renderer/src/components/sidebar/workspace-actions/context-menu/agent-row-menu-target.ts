import type { Placement } from '../../workspace-card/activity/desktop-layout'
import { createContext, useContext } from 'react'
import type { AppState } from '@/store/types'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import type { TabReference } from '@/components/tab-bar/pane-actions/tab-reference'
import type { NativeChatTabSession } from '@/components/tab-bar/session-actions/tab-session-history-switch'
import { getStructuredAgentSessionTabsByPaneKey } from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'

/** The agent row a workspace card's menu opened on; the row reports it while its contextmenu bubbles. */
type SessionBranchActions = {
  key: string
  items: ReadonlyMap<string, Placement>
  move: (kind: 'section' | 'project', name?: string, suggestion?: string) => void
  toggleChildren?: () => void
  expanded: boolean
  toggleParent?: () => void
  detached: boolean
}
export const SessionBranchContext = createContext<SessionBranchActions | null>(null)

export type AgentRowMenuTarget = {
  branch?: SessionBranchActions | null
  event: Event
  element: HTMLElement
  agent: DashboardAgentRow
  open: () => void
}

export const AgentRowMenuTargetContext = createContext<
  ((target: AgentRowMenuTarget) => void) | null
>(null)

/** Inside a workspace card, an agent row is a tab stop (Enter opens it, Shift+F10 its menu) and reports itself to the menu. */
export function useAgentRowMenuTrigger(
  agent: DashboardAgentRow,
  open: () => void,
  sendTargetStatus: string | undefined
): React.HTMLAttributes<HTMLElement> | undefined {
  const branch = useContext(SessionBranchContext)
  const report = useContext(AgentRowMenuTargetContext)
  if (!report || sendTargetStatus !== undefined) {
    return undefined
  }
  return {
    tabIndex: 0,
    onKeyDown: (event) => {
      if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault()
        open()
      }
    },
    onContextMenu: (event) =>
      report({ branch, event: event.nativeEvent, element: event.currentTarget, agent, open })
  }
}

export type AgentRowMenuTab = {
  reference: TabReference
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
