import { useAppStateValue } from '@/store/retained-views/app-state-view'
import {
  useLiveRuntimePaneTitles,
  useLiveTerminalTabTitle
} from '@/store/keyed-subscriptions/use-keyed-store-hooks'
import { getAgentRowConversationName } from '../../../../../shared/agent-status/presentation/agent-row-conversation-name'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { structuredChatDisplayName } from '../../../../../shared/agent-session/view/structured-chat-row-name'
import { resolveAgentRowPaneLiveTitle } from './agent-row-pane-live-title'
import { structuredChatTabById } from '@/lib/agent-session/tab-identity/structured-chat-tab-index'
import { useStructuredChatTabNaming } from '@/runtime/native-chat/naming/structured-conversation-name'
import type { AppState } from '@/store/types'
import type { DashboardAgentRow } from './dashboard-agent-row'
import { useBotForChatTab } from '@/components/bots/bot-workspace'
import { isOwnBotHome } from '../../../../../shared/bots/bot-home-of'
import { resolveTerminalWorkspacePath } from '../../../../../shared/shell/launch/terminal-startup-cwd'
import { folderIdOfSelector } from '../../../../../shared/workspace/identity/workspace-scope'
import { findFolderWorkspaceRecord } from '@/store/folder-workspaces/folder-workspace-record-index'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'

type WorktreeTabs = NonNullable<AppState['tabsByWorktree'][string]>

const tabIndexByTabs = new WeakMap<WorktreeTabs, ReadonlyMap<string, WorktreeTabs[number]>>()

function getIndexedTab(
  tabs: WorktreeTabs | undefined,
  tabId: string
): WorktreeTabs[number] | undefined {
  if (!tabs) {
    return undefined
  }
  let tabIndex = tabIndexByTabs.get(tabs)
  if (!tabIndex) {
    tabIndex = new Map(tabs.map((tab) => [tab.id, tab]))
    tabIndexByTabs.set(tabs, tabIndex)
  }
  return tabIndex.get(tabId)
}

export function useAgentRowConversationName(agent: DashboardAgentRow): string | null {
  return useAgentRowConversationNaming(agent).name
}

/** The row's name, and whether it names a forked native chat (drawn with the fork mark). */
export function useAgentRowConversationNaming(agent: DashboardAgentRow): {
  name: string | null
  forked: boolean
} {
  const parentPaneKey = agent.entry.orchestration?.parentPaneKey
  const usesParentTab =
    agent.lineage?.depth === 1 &&
    parentPaneKey !== undefined &&
    parsePaneKey(parentPaneKey)?.tabId === agent.tab.id
  const cannotOwnTabName = agent.rowSource === 'subagent' || usesParentTab
  const generatedTitlesEnabled = useAppStateValue(
    (s) => !cannotOwnTabName && s.settings?.tabAutoGenerateTitle === true
  )
  const liveTab = useAppStateValue((s) =>
    cannotOwnTabName
      ? undefined
      : getIndexedTab(s.tabsByWorktree[agent.tab.worktreeId], agent.tab.id)
  )
  const structuredTab = useAppStateValue((s) =>
    cannotOwnTabName
      ? undefined
      : structuredChatTabById(s.unifiedTabsByWorktree, agent.tab.worktreeId, agent.tab.id)
  )
  const chatNaming = useStructuredChatTabNaming(structuredTab)
  const homeBot = useBotForChatTab(
    structuredTab ? agent.tab.worktreeId : null,
    structuredTab?.executionHostId
  )
  // The viewer's own Home is "Home"; every other chat, a teammate's Home too, by the host's name.
  const conversationName =
    structuredTab && isOwnBotHome(homeBot, structuredTab.entityId) ? 'Home' : chatNaming.name
  // Parse once per render; selectors run on every store write and must stay allocation-free.
  const ownLeafId = cannotOwnTabName ? null : parsePaneKey(agent.paneKey)?.leafId
  const baselinePaneTitles = useAppStateValue((s) =>
    cannotOwnTabName ? undefined : s.runtimePaneTitlesByTabId?.[agent.tab.id]
  )
  const livePaneTitles = useLiveRuntimePaneTitles(
    cannotOwnTabName ? null : agent.tab.id,
    baselinePaneTitles
  )
  const baseTab = liveTab ?? agent.tab
  const folderId = agent.agentType === 'lumo' ? folderIdOfSelector(baseTab.worktreeId) : undefined
  const folderPath = useAppStoreKeyWhen(
    !!folderId,
    'folderWorkspaces',
    (folders) => folderId && findFolderWorkspaceRecord(folders, folderId)?.folderPath,
    undefined
  )
  const liveTerminalTitle = useLiveTerminalTabTitle(
    cannotOwnTabName ? null : agent.tab.id,
    baseTab.title
  )
  // Select this split pane’s primitive title so sibling focus/title changes cannot rename or re-render its row.
  const paneLiveTitle = useAppStateValue((s) =>
    cannotOwnTabName
      ? undefined
      : resolveAgentRowPaneLiveTitle(
          s.terminalLayoutsByTabId?.[agent.tab.id],
          livePaneTitles,
          ownLeafId,
          agent.runtimePaneId
        )
  )
  // Why: synthetic and same-tab child rows do not own the parent tab's name.
  if (cannotOwnTabName) {
    return { name: null, forked: false }
  }
  const structuredName =
    structuredTab &&
    structuredChatDisplayName(
      structuredTab.customLabel,
      conversationName,
      structuredTab.label,
      chatNaming.userNamed ? 'user' : undefined
    )
  if (structuredName) {
    return { name: structuredName, forked: chatNaming.forkSourceId !== null }
  }
  // Why: attributed rows can arrive before their tab metadata.
  const effectiveTab =
    liveTerminalTitle !== baseTab.title ? { ...baseTab, title: liveTerminalTitle } : baseTab
  const name = getAgentRowConversationName(
    effectiveTab,
    agent.agentType,
    generatedTitlesEnabled,
    paneLiveTitle,
    agent.entry.providerSession?.id,
    agent.entry.providerSession?.cwd ??
      baseTab.startupCwd ??
      folderPath ??
      (agent.agentType === 'lumo'
        ? resolveTerminalWorkspacePath(baseTab.worktreeId, undefined)
        : null)
  )
  return { name, forked: false }
}
