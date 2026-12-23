import type { Bot } from '../../../../shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  BOT_VIEW_PAYLOAD_VERSION,
  type BotViewPersistedGroup,
  type BotViewPersistedTab,
  type BotViewPersistedWorkspace,
  type BotViewTarget,
  type BotViewWindowPayload
} from '../../../../shared/window-ownership/bot-view-window'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type {
  Tab,
  TabGroup,
  TabGroupLayoutNode,
  WorkspaceVisibleTabType
} from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { collectFolderWorkspaceKeysFromSession } from '@/lib/workspace/persistence/workspace-session-hydration-keys'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'

let loadedInitialPayload: BotViewWindowPayload | null = null
let initialPayloadLoaded = false

export function getLoadedBotViewInitialPayload(): BotViewWindowPayload | null {
  return loadedInitialPayload
}

export function hasLoadedBotViewInitialPayload(): boolean {
  return initialPayloadLoaded
}

function toStoreTab(tab: BotViewPersistedTab, sortOrder: number): Tab {
  return {
    id: tab.id,
    worktreeId: tab.worktreeId,
    groupId: tab.groupId,
    contentType: tab.contentType,
    entityId: tab.entityId,
    label: tab.label,
    customLabel: null,
    color: null,
    sortOrder,
    ...(tab.executionHostId ? { executionHostId: tab.executionHostId } : {}),
    ...(tab.agentSessionAgent ? { agentSessionAgent: tab.agentSessionAgent } : {}),
    ...(tab.isPinned ? { isPinned: true } : {}),
    createdAt: tab.createdAt
  }
}

function toStoreGroup(worktreeId: string, group: BotViewPersistedGroup): TabGroup {
  return {
    id: group.id,
    worktreeId,
    tabOrder: [...group.tabOrder],
    activeTabId: group.activeTabId,
    recentTabIds: [...group.recentTabIds]
  }
}

export function applyBotViewWindowPayloadToStore(payload: BotViewWindowPayload | null): void {
  const liveState = useAppStore.getState()
  const unifiedTabs: Record<string, Tab[]> = {}
  const tabGroups: Record<string, TabGroup[]> = {}
  const activeGroupIdByWorktree: Record<string, string> = {}
  const tabGroupLayouts: Record<string, TabGroupLayoutNode> = {}
  const activeTabTypeByWorktree: Record<string, WorkspaceVisibleTabType> = {}

  if (payload) {
    for (const [workspaceKey, workspace] of Object.entries(payload.workspaces)) {
      const tabs = workspace.tabs.map((tab, index) => toStoreTab(tab, index))
      const groups = workspace.groups.map((group) => toStoreGroup(workspaceKey, group))
      if (tabs.length === 0 || groups.length === 0) {
        continue
      }
      unifiedTabs[workspaceKey] = tabs
      tabGroups[workspaceKey] = groups
      activeGroupIdByWorktree[workspaceKey] = workspace.activeGroupId ?? groups[0].id
      tabGroupLayouts[workspaceKey] = workspace.layout ?? { type: 'leaf', groupId: groups[0].id }
      activeTabTypeByWorktree[workspaceKey] = 'agent-session'
    }
  }

  // Preserve any tabs the user already opened while the initial payload read was pending.
  for (const [workspaceKey, liveTabs] of ownWorkspaceEntries(liveState.unifiedTabsByWorktree)) {
    if (liveTabs.length === 0) {
      continue
    }
    const liveGroups = liveState.groupsByWorktree[workspaceKey] ?? []
    if (liveGroups.length === 0) {
      continue
    }
    unifiedTabs[workspaceKey] = liveTabs
    tabGroups[workspaceKey] = liveGroups
    activeGroupIdByWorktree[workspaceKey] =
      liveState.activeGroupIdByWorktree[workspaceKey] ?? liveGroups[0].id
    tabGroupLayouts[workspaceKey] = liveState.layoutByWorktree[workspaceKey] ?? {
      type: 'leaf',
      groupId: liveGroups[0].id
    }
    activeTabTypeByWorktree[workspaceKey] =
      liveState.activeTabTypeByWorktree[workspaceKey] ?? 'agent-session'
  }

  const activeTabId: WorkspaceSessionState['activeTabId'] = null
  const tabsByWorktree: WorkspaceSessionState['tabsByWorktree'] = {}
  const activeTabIdByWorktree: WorkspaceSessionState['activeTabIdByWorktree'] = {}
  const terminalLayoutsByTabId: WorkspaceSessionState['terminalLayoutsByTabId'] = {}
  const session: WorkspaceSessionState = {
    activeRepoId: null,
    activeWorktreeId: liveState.activeWorktreeId,
    activeTabId,
    activeTabIdByWorktree,
    tabsByWorktree,
    terminalLayoutsByTabId,
    unifiedTabs,
    tabGroups,
    tabGroupLayouts,
    activeGroupIdByWorktree,
    activeTabTypeByWorktree
  }
  useAppStore.getState().hydrateTabsSession(session, {
    additionalValidWorkspaceKeys: collectFolderWorkspaceKeysFromSession(session)
  })
  useAppStore.setState({
    activeView: 'terminal',
    workspaceSessionReady: true,
    startupSessionHydrated: true,
    hydrationSucceeded: true
  })
}

export async function hydrateBotViewWindowStartupState(): Promise<void> {
  const getState =
    typeof window !== 'undefined' ? window.api?.ownership?.getBotViewState : undefined
  let payload: BotViewWindowPayload | null = null
  let readSucceeded = true
  if (getState) {
    try {
      payload = await getState()
    } catch (error) {
      readSucceeded = false
      console.warn('[bot-view] Failed to read initial bot view state:', error)
    }
  }
  loadedInitialPayload = payload
  // Keep saving disabled when startup read fails so a transient IPC error never overwrites stored state.
  initialPayloadLoaded = readSucceeded
  if (!readSucceeded) {
    useAppStore.setState({
      activeView: 'terminal',
      workspaceSessionReady: true,
      startupSessionHydrated: true,
      hydrationSucceeded: false
    })
    return
  }
  applyBotViewWindowPayloadToStore(payload)
}

export type BotViewBotRef = Pick<Bot, 'id' | 'hostId' | 'name' | 'folderWorkspaceId'>

export function findActiveBotForState(
  state: AppState,
  bots: readonly BotViewBotRef[]
): BotViewBotRef | null {
  const activeId = state.activeWorktreeId
  if (!activeId) {
    return null
  }
  const activeHostId = state.activeWorkspaceExecutionHostId ?? LOCAL_EXECUTION_HOST_ID
  return (
    bots.find(
      (bot) => bot.hostId === activeHostId && folderWorkspaceKey(bot.folderWorkspaceId) === activeId
    ) ??
    bots.find((bot) => folderWorkspaceKey(bot.folderWorkspaceId) === activeId) ??
    null
  )
}

export function buildBotViewWindowPayload(
  state: AppState,
  bots: readonly BotViewBotRef[]
): BotViewWindowPayload {
  const workspaces: Record<string, BotViewPersistedWorkspace> = {}
  for (const [workspaceKey, tabs] of ownWorkspaceEntries(state.unifiedTabsByWorktree)) {
    const persistedTabs: BotViewPersistedTab[] = []
    const keptIds = new Set<string>()
    for (const tab of tabs) {
      if (tab.contentType !== 'agent-session' && tab.contentType !== 'room') {
        continue
      }
      keptIds.add(tab.id)
      persistedTabs.push({
        id: tab.id,
        worktreeId: tab.worktreeId,
        groupId: tab.groupId,
        contentType: tab.contentType,
        entityId: tab.entityId,
        label: tab.label,
        ...(tab.executionHostId ? { executionHostId: tab.executionHostId } : {}),
        ...(tab.agentSessionAgent ? { agentSessionAgent: tab.agentSessionAgent } : {}),
        ...(tab.isPinned ? { isPinned: true } : {}),
        createdAt: tab.createdAt
      })
    }
    if (persistedTabs.length === 0) {
      continue
    }
    const groups = (state.groupsByWorktree[workspaceKey] ?? [])
      .map((group): BotViewPersistedGroup | null => {
        const tabOrder = group.tabOrder.filter((id) => keptIds.has(id))
        if (tabOrder.length === 0) {
          return null
        }
        const recentTabIds = (group.recentTabIds ?? []).filter((id) => keptIds.has(id))
        const activeTabId =
          group.activeTabId && tabOrder.includes(group.activeTabId)
            ? group.activeTabId
            : (tabOrder[0] ?? null)
        return { id: group.id, tabOrder, activeTabId, recentTabIds }
      })
      .filter((group): group is BotViewPersistedGroup => group !== null)
    if (groups.length === 0) {
      continue
    }
    const groupIds = new Set(groups.map((group) => group.id))
    const rawActiveGroupId = state.activeGroupIdByWorktree[workspaceKey]
    const activeGroupId =
      rawActiveGroupId && groupIds.has(rawActiveGroupId) ? rawActiveGroupId : groups[0].id
    const layout = state.layoutByWorktree[workspaceKey]
    workspaces[workspaceKey] = {
      tabs: persistedTabs,
      groups,
      activeGroupId,
      ...(layout ? { layout } : {})
    }
  }

  const activeBotEntry = findActiveBotForState(state, bots)
  const activeHostId = state.activeWorkspaceExecutionHostId ?? LOCAL_EXECUTION_HOST_ID
  const activeBot: BotViewTarget | null = activeBotEntry
    ? {
        hostId: activeBotEntry.hostId,
        botId: activeBotEntry.id,
        homeWorkspaceKey: folderWorkspaceKey(activeBotEntry.folderWorkspaceId),
        title: activeBotEntry.name
      }
    : (loadedInitialPayload?.activeBot ?? null)
  const activeWorkspace = state.activeWorktreeId
    ? { hostId: activeHostId, workspaceKey: state.activeWorktreeId }
    : (loadedInitialPayload?.activeWorkspace ?? null)

  return {
    v: BOT_VIEW_PAYLOAD_VERSION,
    kind: 'bot-view',
    activeBot,
    activeWorkspace,
    workspaces
  }
}
