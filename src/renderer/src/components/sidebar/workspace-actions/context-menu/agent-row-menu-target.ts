import { createContext, useContext } from 'react'
import type { AppState } from '@/store/types'
import type { DashboardAgentRow } from '@/components/dashboard/rows/dashboard-agent-row'
import type { TabReference } from '@/components/tab-bar/pane-actions/tab-reference'
import type { NativeChatTabSession } from '@/components/tab-bar/session-actions/tab-session-history-switch'
import { getStructuredAgentSessionTabsByPaneKey } from '@/components/native-chat/session/status/structured-agent-session-tabs'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'

/** The agent row a workspace card's menu opened on. */
export type AgentRowMenuTarget = {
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
    // Report in the same capture pass that opens the menu, before Radix focuses its first item.
    onContextMenuCapture: (event) =>
      report({ event: event.nativeEvent, element: event.currentTarget, agent, open })
  }
}

export type AgentRowMenuTab = {
  reference: TabReference
  localChat: { tab: { id: string; worktreeId: string }; nativeChat: NativeChatTabSession } | null
  /** The Orca chat its host deletes; null for a terminal or a chat whose host is unknown. */
  chat: { hostId: ExecutionHostId; sessionId: string } | null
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
    const owner = structuredAgentSessionOwnerForTab(state, chat)
    const local = owner === LOCAL_EXECUTION_HOST_ID
    return {
      reference: { unifiedTabId: chat.id, kind: 'chat', orcaSessionId: chat.entityId },
      chat: owner ? { hostId: owner, sessionId: chat.entityId } : null,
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
        localChat: null,
        chat: null
      }
    : null
}
