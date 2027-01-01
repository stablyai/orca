import { workspaceEditorFiles } from '@/store/slices/editor/tabs/workspace-editor-files'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { OtherWindowTabOverview } from '#shared/window-ownership/window-ownership-contracts'
import { workspaceRefForRenderer } from '@/lib/workspace/ownership/window-ownership-client'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { agentTypeToIconAgent } from '#shared/agent-status/presentation/agent-type-icon-agent'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type {
  CtrlTabOrderMode,
  Tab,
  TabContentType,
  TabGroup
} from '#shared/workspace-layout/tab-groups/tab-types'
import {
  disambiguatePlainShellTabTitles,
  resolveUnifiedTabLabel,
  type PlainShellDisambiguatedLabel
} from '#shared/workspace-layout/tab-groups/tab-title-resolution'
import { resolveTerminalDisplayLabel } from '#shared/workspace-layout/tab-groups/terminal-display-label'
import { resolveOpenTabOccupantAgent } from '@/lib/agent-session/tab-identity/open-tab-occupant-agent'
import {
  readLiveTabLabel,
  readLiveTerminalTabTitle
} from '@/store/keyed-subscriptions/live-tab-title-store'
import { readStructuredChatTabName } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import type { AppState } from '../../../store/types'
import { sanitizeRecentTabIds } from '../../../store/slices/tabs/tab-selection-history'
import type { VisibleTabRef } from '../../../lib/workspace/tabs/order/group-tab-order'
import { displayedTabNavOrder } from '@/lib/workspace/tabs/order/bot-home-tab-order'
import {
  getActiveEntityIdForTabType,
  type TypeCyclableTab
} from '../../../lib/workspace/tabs/tab-type-cycle'

export type RecentTabSwitcherItem = TypeCyclableTab & {
  key: string
  label: string
  contentType: TabContentType
  /** The agent running in a terminal, or a chat's provider; null for a plain shell or an unknown agent. */
  agent: string | null
  /** The host whose agent list names `agent`'s icon: custom agent ids repeat across hosts. */
  agentHostId?: ExecutionHostId
  /** True when dirty, false when clean, undefined when dirty state is unavailable for another window. */
  isDirty?: boolean
  /** Set when the tab is drawn in another window (e.g. a popped-out tab window). */
  ownerWindowKey?: string
  ownerHostId?: ExecutionHostId
  ownerWorkspaceKey?: string
}

type RecentTabSwitcherModel = {
  items: RecentTabSwitcherItem[]
  activeIndex: number
}

export function normalizeCtrlTabOrderMode(
  value: CtrlTabOrderMode | null | undefined
): CtrlTabOrderMode {
  return value === 'sequential' ? 'sequential' : 'mru'
}

function getVisibleTabKey(tab: VisibleTabRef): string {
  return tab.tabId ?? `${tab.type}:${tab.id}`
}

function findActiveGroup(
  state: Pick<AppState, 'activeGroupIdByWorktree' | 'groupsByWorktree'>,
  worktreeId: string
): TabGroup | null {
  const groupId = state.activeGroupIdByWorktree[worktreeId]
  return groupId
    ? ((state.groupsByWorktree[worktreeId] ?? []).find((group) => group.id === groupId) ?? null)
    : null
}

function getActiveVisibleTabKey(
  state: Pick<
    AppState,
    | 'activeBrowserTabId'
    | 'activeFileId'
    | 'activeGroupIdByWorktree'
    | 'activeTabId'
    | 'activeTabType'
    | 'groupsByWorktree'
  >,
  worktreeId: string,
  entries: readonly VisibleTabRef[]
): string | null {
  const group = findActiveGroup(state, worktreeId)
  if (group?.activeTabId && entries.some((entry) => entry.tabId === group.activeTabId)) {
    return group.activeTabId
  }

  const activeEntityId = getActiveEntityIdForTabType(
    state.activeTabType,
    state.activeTabId,
    state.activeFileId,
    state.activeBrowserTabId
  )
  const activeEntry =
    activeEntityId == null
      ? null
      : (entries.find(
          (entry) => entry.type === state.activeTabType && entry.id === activeEntityId
        ) ?? null)
  return activeEntry ? getVisibleTabKey(activeEntry) : null
}

function getTabLabel(
  tab: Tab | undefined,
  generatedTitlesEnabled: boolean,
  fallback: string,
  state: AppState,
  worktreeId: string,
  disambiguatedTerminalTitles: ReadonlyMap<string, PlainShellDisambiguatedLabel>
): string {
  const effectiveTab =
    tab && readLiveTabLabel(tab.id, tab.label) !== tab.label
      ? { ...tab, label: readLiveTabLabel(tab.id, tab.label) }
      : tab
  if (effectiveTab?.contentType === 'agent-session') {
    return readStructuredChatTabName(effectiveTab, state)
  }
  if (effectiveTab?.contentType === 'terminal') {
    return resolveTerminalDisplayLabel({
      tab: effectiveTab,
      worktreeTerminalTabs: state.tabsByWorktree?.[effectiveTab.worktreeId] ?? [],
      generatedTitlesEnabled,
      disambiguatedTitles:
        effectiveTab.worktreeId === worktreeId ? disambiguatedTerminalTitles : undefined,
      fallback
    })
  }
  return resolveUnifiedTabLabel(effectiveTab, generatedTitlesEnabled, fallback)
}

function chatAgent(agent: AgentType | undefined): string | null {
  return agentTypeToIconAgent(agent) ?? (agent && agent !== 'unknown' ? agent : null)
}

function getTabAgent(
  entry: VisibleTabRef,
  tab: Tab | undefined,
  state: AppState,
  worktreeId: string
): string | null {
  if (tab?.contentType === 'agent-session') {
    return chatAgent(tab.agentSessionAgent)
  }
  if (entry.type !== 'terminal') {
    return null
  }
  const terminalTab = state.tabsByWorktree?.[worktreeId]?.find(({ id }) => id === entry.id)
  return resolveOpenTabOccupantAgent({
    tabId: entry.id,
    title: terminalTab
      ? readLiveTerminalTabTitle(terminalTab.id, terminalTab.title)
      : tab && readLiveTabLabel(tab.id, tab.label),
    defaultTitle: terminalTab?.defaultTitle,
    launchAgent: terminalTab?.launchAgent,
    layout: state.terminalLayoutsByTabId[entry.id],
    agentStatusByPaneKey: state.agentStatusByPaneKey,
    sleepingAgentSessionsByPaneKey: state.sleepingAgentSessionsByPaneKey,
    paneForegroundAgentByPaneKey: state.paneForegroundAgentByPaneKey
  })
}

function getAgentHostId(
  tab: Tab | undefined,
  state: AppState,
  worktreeId: string
): ExecutionHostId {
  const chatOwner =
    tab?.contentType === 'agent-session' ? structuredAgentSessionOwnerForTab(state, tab) : null
  return chatOwner ?? getExecutionHostIdForWorktree(state, worktreeId)
}

function toSwitcherItem(
  entry: VisibleTabRef,
  tabById: ReadonlyMap<string, Tab>,
  dirtyFileIds: ReadonlySet<string>,
  generatedTitlesEnabled: boolean,
  state: AppState,
  worktreeId: string,
  disambiguatedTerminalTitles: ReadonlyMap<string, PlainShellDisambiguatedLabel>
): RecentTabSwitcherItem {
  const backingTab = entry.tabId ? tabById.get(entry.tabId) : undefined
  const agent = getTabAgent(entry, backingTab, state, worktreeId)
  return {
    ...entry,
    key: getVisibleTabKey(entry),
    label: getTabLabel(
      backingTab,
      generatedTitlesEnabled,
      entry.id,
      state,
      worktreeId,
      disambiguatedTerminalTitles
    ),
    contentType: backingTab?.contentType ?? (entry.type === 'editor' ? 'editor' : entry.type),
    agent,
    ...(agent ? { agentHostId: getAgentHostId(backingTab, state, worktreeId) } : {}),
    isDirty: entry.type === 'editor' && dirtyFileIds.has(entry.id)
  }
}

function orderByMru(
  entries: readonly VisibleTabRef[],
  tabsByKey: ReadonlyMap<string, RecentTabSwitcherItem>,
  group: TabGroup | null,
  activeKey: string | null
): RecentTabSwitcherItem[] {
  const visibleTabIds = entries.flatMap((entry) => (entry.tabId ? [entry.tabId] : []))
  const recentTabIds = group ? sanitizeRecentTabIds(group.recentTabIds, visibleTabIds) : []
  const ordered: RecentTabSwitcherItem[] = []
  const seen = new Set<string>()

  for (let i = recentTabIds.length - 1; i >= 0; i--) {
    const item = tabsByKey.get(recentTabIds[i])
    if (!item || seen.has(item.key)) {
      continue
    }
    ordered.push(item)
    seen.add(item.key)
  }

  for (const entry of entries) {
    const item = tabsByKey.get(getVisibleTabKey(entry))
    if (!item || seen.has(item.key)) {
      continue
    }
    ordered.push(item)
    seen.add(item.key)
  }

  const activeIndex = activeKey ? ordered.findIndex((item) => item.key === activeKey) : -1
  if (activeIndex > 0) {
    // Why: if persisted MRU data is stale, the active tab still belongs at
    // the top so the first Ctrl+Tab press quick-toggles to the previous tab.
    const [active] = ordered.splice(activeIndex, 1)
    ordered.unshift(active)
  }

  return ordered
}

export function buildRecentTabSwitcherModel(
  state: AppState,
  worktreeId: string,
  mode: CtrlTabOrderMode,
  otherWindowTabs: readonly OtherWindowTabOverview[] = [],
  targetHostId?: ExecutionHostId | null
): RecentTabSwitcherModel | null {
  const visibleEntries = displayedTabNavOrder(state, worktreeId).refs
  const targetRef = workspaceRefForRenderer(
    worktreeId,
    targetHostId ?? state.activeWorkspaceExecutionHostId
  )
  const seenRemoteKeys = new Set(
    visibleEntries.flatMap((entry) =>
      entry.tabId ? [`${targetRef.hostId}|${targetRef.workspaceKey}|${entry.tabId}`] : []
    )
  )
  const remoteItems: RecentTabSwitcherItem[] = []
  for (const entry of otherWindowTabs) {
    if (entry.hostId !== targetRef.hostId || entry.workspaceKey !== targetRef.workspaceKey) {
      continue
    }
    const qualifiedKey = `${entry.hostId}|${entry.workspaceKey}|${entry.tabId}`
    if (seenRemoteKeys.has(qualifiedKey)) {
      continue
    }
    seenRemoteKeys.add(qualifiedKey)
    remoteItems.push({
      type:
        entry.contentType === 'terminal'
          ? 'terminal'
          : entry.contentType === 'browser'
            ? 'browser'
            : 'editor',
      id: entry.entityId,
      tabId: entry.tabId,
      key: qualifiedKey,
      label: entry.title,
      contentType: entry.contentType,
      // Other windows report the provider of a chat, but not the agent in a terminal.
      agent: entry.contentType === 'agent-session' ? chatAgent(entry.agentSessionAgent) : null,
      agentHostId: entry.hostId,
      ...(entry.isDirty !== undefined ? { isDirty: entry.isDirty } : {}),
      ownerWindowKey: entry.windowKey,
      ownerHostId: entry.hostId,
      ownerWorkspaceKey: entry.workspaceKey
    })
  }
  if (visibleEntries.length + remoteItems.length <= 1) {
    return null
  }

  const tabById = new Map(
    (state.unifiedTabsByWorktree[worktreeId] ?? []).map((tab) => [tab.id, tab])
  )
  const dirtyFileIds = new Set(
    workspaceEditorFiles(state.openFiles, state.unifiedTabsByWorktree[worktreeId])
      .filter((file) => file.isDirty)
      .map((file) => file.id)
  )
  const generatedTitlesEnabled = state.settings?.tabAutoGenerateTitle === true
  const disambiguatedTerminalTitles = disambiguatePlainShellTabTitles(
    state.tabsByWorktree?.[worktreeId] ?? [],
    generatedTitlesEnabled
  )
  const itemByKey = new Map(
    visibleEntries.map((entry) => {
      const item = toSwitcherItem(
        entry,
        tabById,
        dirtyFileIds,
        generatedTitlesEnabled,
        state,
        worktreeId,
        disambiguatedTerminalTitles
      )
      return [item.key, item] as const
    })
  )
  const activeKey = getActiveVisibleTabKey(state, worktreeId, visibleEntries)
  const group = findActiveGroup(state, worktreeId)
  const orderedItems = [
    ...(mode === 'mru'
      ? orderByMru(visibleEntries, itemByKey, group, activeKey)
      : visibleEntries.map((entry) => itemByKey.get(getVisibleTabKey(entry))!).filter(Boolean)),
    ...remoteItems
  ]

  const activeIndex = activeKey ? orderedItems.findIndex((item) => item.key === activeKey) : -1
  return {
    items: orderedItems,
    activeIndex
  }
}

export function getNextRecentTabSwitcherIndex(
  itemCount: number,
  currentIndex: number,
  direction: 1 | -1
): number {
  if (itemCount <= 0) {
    return -1
  }
  if (currentIndex < 0) {
    return direction > 0 ? 0 : itemCount - 1
  }
  return (currentIndex + direction + itemCount) % itemCount
}
