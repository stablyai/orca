import type { ClosedChatTabSnapshot } from '@/store/slices/tabs/recently-closed-chat-tabs'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import type { AgentStatusEntry, AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { UNNAMED_THREAD_HOME } from '#shared/folder-workspaces/thread-home'
import type { Tab, TabGroup } from '#shared/workspace-layout/tab-groups/tab-types'
import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { canReopenThread } from '../threads/can-reopen-thread'
import type { SavedThread } from '../threads/thread-record'
import { SHARED_THREAD_HOME_NAME } from '../worktree-list/listing/no-project-rows'
import { savedThreadFromClosedChatSnapshot } from './standalone-saved-threads'
import type { StandaloneSidebarChat, StandaloneSidebarChatStatus } from './standalone-sidebar-chats'

type RowBuilderInput = {
  readonly groupsByWorktree?: Readonly<Record<string, readonly TabGroup[] | undefined>>
  readonly activeGroupIdByWorktree?: Readonly<Record<string, string | undefined>>
  readonly savedThreadsByWorkspaceHost?: ReadonlyMap<string, SavedThread>
  readonly recentlyClosedChatTabsByWorktree?: Readonly<
    Record<string, readonly ClosedChatTabSnapshot[] | undefined>
  >
  readonly agentStatusByPaneKey?: ReadonlyMap<string, AgentStatusEntry>
  readonly acknowledgedAgentsByPaneKey?: Readonly<Record<string, number | undefined>>
  readonly chatNamesBySessionId?: ReadonlyMap<string, string>
  readonly activeWorkspaceKey?: string | null
  readonly activeWorkspaceExecutionHostId?: ExecutionHostId | null
  readonly activeTabId?: string | null
  readonly untitledLabel: string
}

const STATUS_PRIORITY: Readonly<Record<StandaloneSidebarChatStatus, number>> = {
  'needs-input': 2,
  working: 1,
  idle: 0
}

function statusFromEntry(entry: AgentStatusEntry | undefined): StandaloneSidebarChatStatus {
  if (!entry) {
    return 'idle'
  }
  if (entry.state === 'blocked' || entry.state === 'waiting') {
    return 'needs-input'
  }
  return entry.state === 'working' ? 'working' : 'idle'
}

function isEntryUnread(
  paneKey: string,
  entry: AgentStatusEntry | undefined,
  acknowledged: Readonly<Record<string, number | undefined>> | undefined
): boolean {
  if (!entry || entry.state !== 'done' || entry.sessionBoundary) {
    return false
  }
  const completedAt = entry.turnEndedAt ?? entry.stateStartedAt ?? entry.updatedAt
  const acknowledgedAt = acknowledged?.[paneKey] ?? 0
  return completedAt > acknowledgedAt
}

function pickTabTitle(
  tab: Tab,
  chatNamesBySessionId: ReadonlyMap<string, string> | undefined,
  allowGenericChatLabel: boolean
): string | null {
  const candidates = [
    tab.customLabel?.trim(),
    chatNamesBySessionId?.get(tab.entityId)?.trim(),
    tab.generatedLabel?.trim(),
    tab.label.trim()
  ]
  for (const candidate of candidates) {
    if (
      candidate &&
      candidate !== UNNAMED_THREAD_HOME &&
      (allowGenericChatLabel || candidate !== 'Chat')
    ) {
      return candidate
    }
  }
  return null
}

function pickFolderTitle(
  folder: FolderWorkspace,
  primaryTab: Tab | null,
  chatNamesBySessionId: ReadonlyMap<string, string> | undefined,
  untitledLabel: string
): string {
  const rawName = folder.name.trim()
  const hasExplicitFolderName =
    rawName.length > 0 &&
    (folder.pendingFirstAgentMessageRename === false ||
      (rawName !== UNNAMED_THREAD_HOME && rawName !== SHARED_THREAD_HOME_NAME))
  if (hasExplicitFolderName) {
    return rawName
  }
  if (primaryTab) {
    const tabTitle = pickTabTitle(primaryTab, chatNamesBySessionId, false)
    if (tabTitle) {
      return tabTitle
    }
  }
  return untitledLabel
}

function isWorkspaceActiveOnHost(
  workspaceKey: string,
  hostId: ExecutionHostId,
  input: Pick<RowBuilderInput, 'activeWorkspaceKey' | 'activeWorkspaceExecutionHostId'>
): boolean {
  if (input.activeWorkspaceKey !== workspaceKey) {
    return false
  }
  const activeHost = input.activeWorkspaceExecutionHostId
  return !activeHost || activeHost === hostId
}

/** Structured-chat activation updates groupsByWorktree[group].activeTabId rather than top-level activeTabId. */
function resolveActiveTabIdForWorkspace(
  workspaceKey: string,
  input: Pick<RowBuilderInput, 'groupsByWorktree' | 'activeGroupIdByWorktree' | 'activeTabId'>
): string | null {
  const groups = input.groupsByWorktree?.[workspaceKey]
  if (groups && groups.length > 0) {
    const activeGroupId = input.activeGroupIdByWorktree?.[workspaceKey]
    const activeGroup = activeGroupId
      ? groups.find((group) => group.id === activeGroupId)
      : groups.length === 1
        ? groups[0]
        : groups.find((group) => group.activeTabId !== null)
    return activeGroup?.activeTabId ?? null
  }
  return input.activeTabId ?? null
}

function tabActivityTimestamp(tab: Tab, entry: AgentStatusEntry | undefined): number {
  return Math.max(tab.createdAt || 0, entry?.updatedAt || 0, entry?.stateStartedAt || 0)
}

function savedThreadRecencyTimestamp(saved: SavedThread): number {
  return Math.max(saved.turn ?? 0, saved.sentAt ?? 0, saved.at || 0)
}

function recentClosedChatRecencyTimestamp(
  snapshot: ClosedChatTabSnapshot,
  agentStatusByPaneKey: ReadonlyMap<string, AgentStatusEntry> | undefined
): number {
  const entry = agentStatusByPaneKey?.get(chatPaneKey(snapshot.sessionId))
  return Math.max(
    snapshot.closedAt ?? 0,
    entry?.turnEndedAt ?? 0,
    entry?.updatedAt ?? 0,
    entry?.stateStartedAt ?? 0
  )
}

function resolveReopenableThreadForClosedFolder(
  folder: FolderWorkspace,
  hostId: ExecutionHostId,
  workspaceKey: string,
  title: string,
  input: Pick<
    RowBuilderInput,
    'savedThreadsByWorkspaceHost' | 'recentlyClosedChatTabsByWorktree' | 'agentStatusByPaneKey'
  >
): SavedThread | null {
  const hostIdentity = composeWorktreeHostIdentity(hostId, workspaceKey)
  const rawSaved = input.savedThreadsByWorkspaceHost?.get(hostIdentity)
  const validSaved =
    rawSaved &&
    !rawSaved.deleted &&
    rawSaved.host === hostId &&
    rawSaved.workspace === workspaceKey &&
    canReopenThread(rawSaved)
      ? rawSaved
      : null
  const recent = input.recentlyClosedChatTabsByWorktree?.[workspaceKey]?.find(
    (snapshot) => snapshot.executionHostId === hostId
  )
  if (!recent) {
    return validSaved
  }
  const recentRecency = recentClosedChatRecencyTimestamp(recent, input.agentStatusByPaneKey)
  if (validSaved) {
    if (validSaved.chat === recent.sessionId) {
      return validSaved
    }
    if (recentRecency <= savedThreadRecencyTimestamp(validSaved)) {
      return validSaved
    }
  }
  return savedThreadFromClosedChatSnapshot(
    recent,
    folder,
    hostId,
    workspaceKey,
    title,
    recentRecency
  )
}

export function buildSharedHomeTabChats(
  folder: FolderWorkspace,
  hostId: ExecutionHostId,
  workspaceKey: string,
  chatTabs: readonly Tab[],
  input: RowBuilderInput
): StandaloneSidebarChat[] {
  const workspaceActive = isWorkspaceActiveOnHost(workspaceKey, hostId, input)
  const frontTabId = resolveActiveTabIdForWorkspace(workspaceKey, input)
  return chatTabs.map((tab) => {
    const paneKey = chatPaneKey(tab.entityId)
    const entry = input.agentStatusByPaneKey?.get(paneKey)
    const activityAt = tabActivityTimestamp(tab, entry)
    return {
      key: `${hostId}|${workspaceKey}|${tab.entityId}`,
      kind: 'shared-home-tab',
      hostId,
      folderWorkspaceId: folder.id,
      workspaceKey,
      tabId: tab.id,
      sessionId: tab.entityId,
      paneKey,
      title: pickTabTitle(tab, input.chatNamesBySessionId, true) ?? input.untitledLabel,
      agentType: entry?.agentType ?? tab.agentSessionAgent ?? folder.createdWithAgent ?? null,
      status: statusFromEntry(entry),
      unread: isEntryUnread(paneKey, entry, input.acknowledgedAgentsByPaneKey),
      isOpen: true,
      isActive: workspaceActive && frontTabId === tab.id,
      isPinned: Boolean(tab.isPinned),
      isArchived: folder.isArchived,
      lastActivityAt: activityAt,
      updatedAt: Math.max(tab.createdAt || 0, entry?.updatedAt || 0),
      createdAt: tab.createdAt || 0,
      reopenableThread: null
    }
  })
}

export function buildFolderChat(
  folder: FolderWorkspace,
  hostId: ExecutionHostId,
  workspaceKey: string,
  chatTabs: readonly Tab[],
  allHostTabs: readonly Tab[],
  input: RowBuilderInput
): StandaloneSidebarChat {
  const frontTabId = resolveActiveTabIdForWorkspace(workspaceKey, input)
  let primaryTab: Tab | null = null
  let primaryActivity = -1
  let status: StandaloneSidebarChatStatus = 'idle'
  let unread = Boolean(folder.isUnread)
  let latestActivity = Math.max(
    folder.lastActivityAt || 0,
    folder.updatedAt || 0,
    folder.createdAt || 0
  )
  let agentType: AgentType | null = folder.createdWithAgent ?? null

  for (const tab of chatTabs) {
    const paneKey = chatPaneKey(tab.entityId)
    const entry = input.agentStatusByPaneKey?.get(paneKey)
    const tabStatus = statusFromEntry(entry)
    if (STATUS_PRIORITY[tabStatus] > STATUS_PRIORITY[status]) {
      status = tabStatus
    }
    if (isEntryUnread(paneKey, entry, input.acknowledgedAgentsByPaneKey)) {
      unread = true
    }
    const activity = tabActivityTimestamp(tab, entry)
    if (activity > latestActivity) {
      latestActivity = activity
    }
    const isFrontTab = frontTabId === tab.id
    if (isFrontTab || activity > primaryActivity) {
      primaryTab = tab
      primaryActivity = isFrontTab ? Number.POSITIVE_INFINITY : activity
      agentType = entry?.agentType ?? tab.agentSessionAgent ?? agentType
    }
  }

  const isOpen = allHostTabs.length > 0
  const title = pickFolderTitle(folder, primaryTab, input.chatNamesBySessionId, input.untitledLabel)
  const reopenableThread = isOpen
    ? null
    : resolveReopenableThreadForClosedFolder(folder, hostId, workspaceKey, title, input)
  const paneKey = primaryTab ? chatPaneKey(primaryTab.entityId) : null
  return {
    key: `${hostId}|${workspaceKey}`,
    kind: 'folder',
    hostId,
    folderWorkspaceId: folder.id,
    workspaceKey,
    tabId: primaryTab?.id ?? null,
    sessionId: primaryTab?.entityId ?? null,
    paneKey,
    title,
    agentType,
    status,
    unread,
    isOpen,
    isActive: isWorkspaceActiveOnHost(workspaceKey, hostId, input),
    isPinned: Boolean(folder.isPinned),
    isArchived: Boolean(folder.isArchived),
    lastActivityAt: latestActivity,
    updatedAt: Math.max(folder.updatedAt || 0, latestActivity),
    createdAt: folder.createdAt || 0,
    reopenableThread
  }
}

export function compareStandaloneChats(a: StandaloneSidebarChat, b: StandaloneSidebarChat): number {
  if (a.isPinned !== b.isPinned) {
    return a.isPinned ? -1 : 1
  }
  if (a.lastActivityAt !== b.lastActivityAt) {
    return b.lastActivityAt - a.lastActivityAt
  }
  if (a.updatedAt !== b.updatedAt) {
    return b.updatedAt - a.updatedAt
  }
  if (a.createdAt !== b.createdAt) {
    return b.createdAt - a.createdAt
  }
  const titleOrder = a.title.localeCompare(b.title)
  if (titleOrder !== 0) {
    return titleOrder
  }
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0
}
