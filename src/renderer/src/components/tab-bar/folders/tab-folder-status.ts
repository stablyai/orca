import type { AppState } from '@/store/types'
import { resolveWorktreeStatus } from '@/lib/workspace/activity/worktree-status'
import { hasAwakeStructuredChat } from '@/store/slices/agent-status/structured-sessions/structured-chat-slept-at'
import { chatPaneAddressTabId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import {
  createAgentPaneActivityFlags,
  type AgentPaneActivityFlags,
  type WorktreeStatus
} from '../../../../../shared/worktree/row-display/worktree-status-rollup'
import {
  getTerminalTabActivityFlags,
  resolveTerminalTabActivityStatus,
  resolveTerminalTabAttentionBadge,
  terminalTabHasUnreadActivity,
  type TerminalTabAttentionBadge
} from '../terminal-tabs/terminal-tab-activity-status'
import type { TabBarItem } from '../model/tab-bar-item-model'
import { botGroupRoomSessions } from '@/lib/bot-group-room-sessions'

/** The store fields a tab's status reads; subscribers list the same keys. */
type TabFolderStatusState = Pick<
  AppState,
  | 'agentStatusByPaneKey'
  | 'agentStatusEpoch'
  | 'ptyIdsByTabId'
  | 'runtimePaneTitlesByTabId'
  | 'terminalLayoutsByTabId'
  | 'paneForegroundAgentByPaneKey'
  | 'unreadTerminalTabs'
  | 'unreadAgentCompletionPanes'
  | 'structuredChatSleptAtByPaneKey'
>

/** What the strip resolves a tab's status from; null for tabs that carry none (files, pages). */
export type TabFolderStatusSource = {
  /** The strip's id for the tab, which terminal-attention unread is keyed by. */
  visibleId: string
  /** As the strip's tab passes it: a chat under its pane address. */
  statusTab: Pick<TerminalTab, 'id' | 'title' | 'launchAgent'>
  chat: Tab | null
  /** A room's: its unread is its members' sessions', as its tab in the strip shows it. */
  roomId?: string
}

export function tabFolderStatusSource(item: TabBarItem): TabFolderStatusSource | null {
  switch (item.type) {
    case 'terminal':
      return {
        visibleId: item.id,
        statusTab: {
          id: item.data.id,
          title: item.data.title,
          launchAgent: item.data.launchAgent
        },
        chat: null
      }
    case 'agent-session':
      return {
        visibleId: item.id,
        statusTab: { id: chatPaneAddressTabId(item.data.entityId), title: item.data.label },
        chat: item.data
      }
    case 'room':
      return {
        visibleId: item.id,
        statusTab: { id: item.id, title: item.data.label },
        chat: null,
        roomId: item.data.entityId
      }
    case 'editor':
    case 'browser':
    case 'simulator':
      return null
  }
}

function hasUnread(source: TabFolderStatusSource, s: TabFolderStatusState): boolean {
  if (source.roomId !== undefined) {
    return botGroupRoomSessions(source.roomId).some((session) =>
      terminalTabHasUnreadActivity({
        terminalTabId: session.id,
        unreadTerminalTabs: s.unreadTerminalTabs,
        unreadAgentCompletionPanes: s.unreadAgentCompletionPanes
      })
    )
  }
  return terminalTabHasUnreadActivity({
    terminalTabId: source.visibleId,
    completionTabId: source.statusTab.id,
    unreadTerminalTabs: s.unreadTerminalTabs,
    unreadAgentCompletionPanes: s.unreadAgentCompletionPanes
  })
}

/** One tab's badge, by the strip's status and the attention order its tabs and recent rows share. */
export function tabFolderTabBadge(
  source: TabFolderStatusSource | null,
  s: TabFolderStatusState
): TerminalTabAttentionBadge | null {
  if (!source) {
    return null
  }
  const status = resolveTerminalTabActivityStatus({
    tab: source.statusTab,
    agentStatusByPaneKey: s.agentStatusByPaneKey,
    agentStatusEpoch: s.agentStatusEpoch,
    runtimePaneTitlesByTabId: s.runtimePaneTitlesByTabId,
    ptyIdsByTabId: s.ptyIdsByTabId,
    terminalLayout: s.terminalLayoutsByTabId?.[source.statusTab.id],
    paneForegroundAgentByPaneKey: s.paneForegroundAgentByPaneKey
  })
  return resolveTerminalTabAttentionBadge({ status, hasUnread: hasUnread(source, s) })
}

export type TabFolderRollup = { status: WorktreeStatus; unread: boolean }

/** Many tabs as one status, by the rule a workspace card rolls up its panes with. */
export function tabFolderRollup(
  sources: readonly TabFolderStatusSource[],
  chats: readonly Tab[],
  s: TabFolderStatusState
): TabFolderRollup {
  const flagsByTabId = getTerminalTabActivityFlags(s.agentStatusByPaneKey, s.agentStatusEpoch)
  const flags: AgentPaneActivityFlags = createAgentPaneActivityFlags()
  const agentStatusPaneIdsByTabId: Record<string, ReadonlySet<string>> = {}
  const stalePaneIdsByTabId: Record<string, ReadonlySet<string>> = {}
  for (const source of sources) {
    const tabFlags = flagsByTabId.get(source.statusTab.id)
    if (!tabFlags) {
      continue
    }
    agentStatusPaneIdsByTabId[source.statusTab.id] = tabFlags.paneIds
    stalePaneIdsByTabId[source.statusTab.id] = tabFlags.stalePaneIds
    flags.hasPermission ||= tabFlags.hasPermission
    flags.hasLiveWorking ||= tabFlags.hasLiveWorking
    flags.hasLiveMonitoring ||= tabFlags.hasLiveMonitoring
    flags.hasFailed ||= tabFlags.hasFailed
    flags.hasInterrupted ||= tabFlags.hasInterrupted
    flags.hasUnconfirmed ||= tabFlags.hasUnconfirmed
    flags.hasLiveDone ||= tabFlags.hasLiveDone
  }
  const status = resolveWorktreeStatus({
    tabs: sources.map((source) => source.statusTab),
    browserTabs: [],
    hasStructuredChat: hasAwakeStructuredChat(chats, s.structuredChatSleptAtByPaneKey),
    ptyIdsByTabId: s.ptyIdsByTabId,
    runtimePaneTitlesByTabId: s.runtimePaneTitlesByTabId,
    agentStatusPaneIdsByTabId,
    stalePaneIdsByTabId,
    terminalLayoutsByTabId: s.terminalLayoutsByTabId,
    paneForegroundAgentByPaneKey: s.paneForegroundAgentByPaneKey,
    ...flags
  })
  return { status, unread: sources.some((source) => hasUnread(source, s)) }
}
