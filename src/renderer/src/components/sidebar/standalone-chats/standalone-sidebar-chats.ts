import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import type { AgentStatusEntry, AgentType } from '#shared/agent-status/contracts/agent-status-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import {
  getFolderWorkspaceHostIdentity,
  getFolderWorkspaceWorktree,
  getFolderWorkspaceWorktreeHostId
} from '#shared/folder-workspaces/folder-workspace-worktree'
import {
  isThreadHomeRequestOrGroup,
  UNNAMED_THREAD_HOME
} from '#shared/folder-workspaces/thread-home'
import {
  withoutRelayedWslCopies,
  type RelayedWslCopies
} from '#shared/remote-runtime/relay/relayed-wsl-listed-copies'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import {
  isSharedThreadHome,
  SHARED_THREAD_HOME_NAME
} from '../worktree-list/listing/no-project-rows'

type StandaloneSidebarChatStatus = 'needs-input' | 'working' | 'idle'

export type StandaloneSidebarChat = {
  readonly key: string
  readonly kind: 'folder' | 'shared-home-tab'
  readonly hostId: ExecutionHostId
  readonly folderWorkspaceId: string
  readonly workspaceKey: string
  readonly tabId: string | null
  readonly sessionId: string | null
  readonly paneKey: string | null
  readonly title: string
  readonly agentType: AgentType | null
  readonly status: StandaloneSidebarChatStatus
  readonly unread: boolean
  readonly isOpen: boolean
  readonly isActive: boolean
  readonly isPinned: boolean
  readonly isArchived: boolean
  readonly lastActivityAt: number
  readonly updatedAt: number
  readonly createdAt: number
}

export type StandaloneSidebarChatsSummary = {
  readonly total: number
  readonly needsAttention: number
  readonly working: number
  readonly unread: number
}

export type StandaloneSidebarChatsPartition = {
  readonly chats: readonly StandaloneSidebarChat[]
  readonly archivedChats: readonly StandaloneSidebarChat[]
  readonly summary: StandaloneSidebarChatsSummary
}

type StandaloneSidebarChatsInput = {
  readonly folders: readonly FolderWorkspace[]
  readonly unifiedTabsByWorktree: Readonly<Record<string, readonly Tab[] | undefined>>
  readonly agentStatusByPaneKey?: ReadonlyMap<string, AgentStatusEntry>
  readonly acknowledgedAgentsByPaneKey?: Readonly<Record<string, number | undefined>>
  readonly runtimeAgentOrchestrationByPaneKey?: Readonly<Record<string, unknown>>
  readonly botHomeIdentities?: ReadonlySet<string>
  readonly botHomeFolderIds?: ReadonlySet<string>
  readonly visibleHostIds?: ReadonlySet<ExecutionHostId> | null
  readonly relayedWslCopies?: RelayedWslCopies
  readonly chatNamesBySessionId?: ReadonlyMap<string, string>
  readonly activeWorkspaceKey?: string | null
  readonly activeWorkspaceExecutionHostId?: ExecutionHostId | null
  readonly activeTabId?: string | null
  readonly untitledLabel: string
}

type StandaloneChatActionTarget =
  | {
      readonly kind: 'folder'
      readonly hostId: ExecutionHostId
      readonly folderWorkspaceId: string
      readonly workspaceKey: string
      readonly tabId: string | null
      readonly sessionId: string | null
      readonly canArchive: true
      readonly canPin: true
    }
  | {
      readonly kind: 'shared-home-tab'
      readonly hostId: ExecutionHostId
      readonly folderWorkspaceId: string
      readonly workspaceKey: string
      readonly tabId: string
      readonly sessionId: string
      readonly canArchive: false
      readonly canPin: false
    }

const STATUS_PRIORITY: Readonly<Record<StandaloneSidebarChatStatus, number>> = {
  'needs-input': 2,
  working: 1,
  idle: 0
}

function isStandaloneChatFolder(
  folder: FolderWorkspace,
  hostId: ExecutionHostId,
  input: Pick<
    StandaloneSidebarChatsInput,
    'botHomeIdentities' | 'botHomeFolderIds' | 'visibleHostIds'
  >
): boolean {
  if (
    !isThreadHomeRequestOrGroup(folder.projectGroupId) ||
    folder.projectId ||
    folder.botOwner ||
    folder.orchestrationProvenance
  ) {
    return false
  }
  if (input.visibleHostIds && !input.visibleHostIds.has(hostId)) {
    return false
  }
  if (input.botHomeFolderIds?.has(folder.id)) {
    return false
  }
  const identity = getFolderWorkspaceHostIdentity(folder)
  return !input.botHomeIdentities?.has(identity)
}

function tabBelongsToHost(tab: Tab, hostId: ExecutionHostId): boolean {
  return tab.executionHostId !== undefined
    ? tab.executionHostId === hostId
    : hostId === LOCAL_EXECUTION_HOST_ID
}

function isWorkerChatTab(
  paneKey: string,
  entry: AgentStatusEntry | undefined,
  orchestration: Readonly<Record<string, unknown>> | undefined
): boolean {
  return Boolean(orchestration?.[paneKey] || entry?.orchestration)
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
  input: Pick<StandaloneSidebarChatsInput, 'activeWorkspaceKey' | 'activeWorkspaceExecutionHostId'>
): boolean {
  if (input.activeWorkspaceKey !== workspaceKey) {
    return false
  }
  const activeHost = input.activeWorkspaceExecutionHostId
  return !activeHost || activeHost === hostId
}

function tabActivityTimestamp(tab: Tab, entry: AgentStatusEntry | undefined): number {
  return Math.max(tab.createdAt || 0, entry?.updatedAt || 0, entry?.stateStartedAt || 0)
}

function buildSharedHomeTabChats(
  folder: FolderWorkspace,
  hostId: ExecutionHostId,
  workspaceKey: string,
  chatTabs: readonly Tab[],
  input: StandaloneSidebarChatsInput
): StandaloneSidebarChat[] {
  const workspaceActive = isWorkspaceActiveOnHost(workspaceKey, hostId, input)
  return chatTabs.map((tab) => {
    const paneKey = chatPaneKey(tab.entityId)
    const entry = input.agentStatusByPaneKey?.get(paneKey)
    const activityAt = Math.max(
      tabActivityTimestamp(tab, entry),
      folder.lastActivityAt || 0,
      folder.updatedAt || 0
    )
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
      isActive: workspaceActive && input.activeTabId === tab.id,
      isPinned: Boolean(tab.isPinned),
      isArchived: folder.isArchived,
      lastActivityAt: activityAt,
      updatedAt: Math.max(tab.createdAt || 0, entry?.updatedAt || 0),
      createdAt: tab.createdAt || folder.createdAt || 0
    }
  })
}

function buildFolderChat(
  folder: FolderWorkspace,
  hostId: ExecutionHostId,
  workspaceKey: string,
  chatTabs: readonly Tab[],
  allHostTabs: readonly Tab[],
  input: StandaloneSidebarChatsInput
): StandaloneSidebarChat {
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
    const isFrontTab = input.activeTabId === tab.id
    if (isFrontTab || activity > primaryActivity) {
      primaryTab = tab
      primaryActivity = isFrontTab ? Number.POSITIVE_INFINITY : activity
      agentType = entry?.agentType ?? tab.agentSessionAgent ?? agentType
    }
  }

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
    title: pickFolderTitle(folder, primaryTab, input.chatNamesBySessionId, input.untitledLabel),
    agentType,
    status,
    unread,
    isOpen: allHostTabs.length > 0,
    isActive: isWorkspaceActiveOnHost(workspaceKey, hostId, input),
    isPinned: Boolean(folder.isPinned),
    isArchived: Boolean(folder.isArchived),
    lastActivityAt: latestActivity,
    updatedAt: Math.max(folder.updatedAt || 0, latestActivity),
    createdAt: folder.createdAt || 0
  }
}

function compareStandaloneChats(a: StandaloneSidebarChat, b: StandaloneSidebarChat): number {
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

export function summarizeStandaloneSidebarChats(
  chats: readonly StandaloneSidebarChat[]
): StandaloneSidebarChatsSummary {
  let needsAttention = 0
  let working = 0
  let unread = 0
  for (const chat of chats) {
    if (chat.status === 'needs-input') {
      needsAttention += 1
    } else if (chat.status === 'working') {
      working += 1
    }
    if (chat.unread) {
      unread += 1
    }
  }
  return { total: chats.length, needsAttention, working, unread }
}

export function selectStandaloneSidebarChats(
  input: StandaloneSidebarChatsInput
): StandaloneSidebarChatsPartition {
  const candidates = input.folders.filter((folder) =>
    isStandaloneChatFolder(folder, getFolderWorkspaceWorktreeHostId(folder), input)
  )
  const deduped = [
    ...withoutRelayedWslCopies(candidates, getFolderWorkspaceHostIdentity, input.relayedWslCopies)
  ]
  const chats: StandaloneSidebarChat[] = []
  const archivedChats: StandaloneSidebarChat[] = []

  for (const folder of deduped) {
    const hostId = getFolderWorkspaceWorktreeHostId(folder)
    const workspaceKey = folderWorkspaceKey(folder.id)
    const allHostTabs = (input.unifiedTabsByWorktree[workspaceKey] ?? []).filter((tab) =>
      tabBelongsToHost(tab, hostId)
    )
    const chatTabs = allHostTabs.filter((tab) => {
      if (tab.contentType !== 'agent-session') {
        return false
      }
      const paneKey = chatPaneKey(tab.entityId)
      return !isWorkerChatTab(
        paneKey,
        input.agentStatusByPaneKey?.get(paneKey),
        input.runtimeAgentOrchestrationByPaneKey
      )
    })

    if (isSharedThreadHome(getFolderWorkspaceWorktree(folder))) {
      if (chatTabs.length === 0) {
        continue
      }
      const expanded = buildSharedHomeTabChats(folder, hostId, workspaceKey, chatTabs, input)
      for (const entry of expanded) {
        if (entry.isArchived) {
          archivedChats.push(entry)
        } else {
          chats.push(entry)
        }
      }
      continue
    }

    const row = buildFolderChat(folder, hostId, workspaceKey, chatTabs, allHostTabs, input)
    if (row.isArchived) {
      archivedChats.push(row)
    } else {
      chats.push(row)
    }
  }

  chats.sort(compareStandaloneChats)
  archivedChats.sort(compareStandaloneChats)
  return {
    chats,
    archivedChats,
    summary: summarizeStandaloneSidebarChats(chats)
  }
}

function sameChatRow(a: StandaloneSidebarChat, b: StandaloneSidebarChat): boolean {
  return (
    a.key === b.key &&
    a.kind === b.kind &&
    a.hostId === b.hostId &&
    a.folderWorkspaceId === b.folderWorkspaceId &&
    a.workspaceKey === b.workspaceKey &&
    a.tabId === b.tabId &&
    a.sessionId === b.sessionId &&
    a.paneKey === b.paneKey &&
    a.title === b.title &&
    a.agentType === b.agentType &&
    a.status === b.status &&
    a.unread === b.unread &&
    a.isOpen === b.isOpen &&
    a.isActive === b.isActive &&
    a.isPinned === b.isPinned &&
    a.isArchived === b.isArchived &&
    a.lastActivityAt === b.lastActivityAt &&
    a.updatedAt === b.updatedAt &&
    a.createdAt === b.createdAt
  )
}

function sameChatList(
  previous: readonly StandaloneSidebarChat[],
  next: readonly StandaloneSidebarChat[]
): boolean {
  return previous.length === next.length && previous.every((row, index) => row === next[index])
}

/** Preserves row and partition object identities across store updates that do not change standalone chats. */
export function createStandaloneSidebarChatsSelector(): (
  input: StandaloneSidebarChatsInput
) => StandaloneSidebarChatsPartition {
  let previousRows = new Map<string, StandaloneSidebarChat>()
  let previousResult: StandaloneSidebarChatsPartition | null = null

  return (input) => {
    const raw = selectStandaloneSidebarChats(input)
    const nextRows = new Map<string, StandaloneSidebarChat>()
    const reuse = (row: StandaloneSidebarChat): StandaloneSidebarChat => {
      const prior = previousRows.get(row.key)
      const stable = prior && sameChatRow(prior, row) ? prior : row
      nextRows.set(stable.key, stable)
      return stable
    }
    const chats = raw.chats.map(reuse)
    const archivedChats = raw.archivedChats.map(reuse)
    previousRows = nextRows

    if (
      previousResult &&
      sameChatList(previousResult.chats, chats) &&
      sameChatList(previousResult.archivedChats, archivedChats) &&
      previousResult.summary.total === raw.summary.total &&
      previousResult.summary.needsAttention === raw.summary.needsAttention &&
      previousResult.summary.working === raw.summary.working &&
      previousResult.summary.unread === raw.summary.unread
    ) {
      return previousResult
    }

    previousResult = {
      chats:
        previousResult && sameChatList(previousResult.chats, chats) ? previousResult.chats : chats,
      archivedChats:
        previousResult && sameChatList(previousResult.archivedChats, archivedChats)
          ? previousResult.archivedChats
          : archivedChats,
      summary: raw.summary
    }
    return previousResult
  }
}

export function resolveStandaloneChatActionTarget(
  chat: StandaloneSidebarChat
): StandaloneChatActionTarget {
  if (chat.kind === 'shared-home-tab' && chat.tabId && chat.sessionId) {
    return {
      kind: 'shared-home-tab',
      hostId: chat.hostId,
      folderWorkspaceId: chat.folderWorkspaceId,
      workspaceKey: chat.workspaceKey,
      tabId: chat.tabId,
      sessionId: chat.sessionId,
      canArchive: false,
      canPin: false
    }
  }
  return {
    kind: 'folder',
    hostId: chat.hostId,
    folderWorkspaceId: chat.folderWorkspaceId,
    workspaceKey: chat.workspaceKey,
    tabId: chat.tabId,
    sessionId: chat.sessionId,
    canArchive: true,
    canPin: true
  }
}

/** Narrowing to one local or paired-server host starts new standalone chats on that host; SSH hosts fall back. */
export function resolveNewStandaloneChatHostId(
  visibleHostIds: ReadonlySet<ExecutionHostId> | null | undefined
): ExecutionHostId | undefined {
  if (!visibleHostIds || visibleHostIds.size !== 1) {
    return undefined
  }
  const [onlyHost] = visibleHostIds
  const parsed = onlyHost ? parseRoutableExecutionHostId(onlyHost) : null
  if (!parsed || parsed.kind === 'ssh') {
    return undefined
  }
  return parsed.id
}

export function showsStandaloneChatsSection({
  popoutWindow,
  showingAgents,
  threadListOnly,
  threadsSectionShown
}: {
  popoutWindow: boolean
  showingAgents: boolean
  threadListOnly: boolean
  threadsSectionShown: boolean
}): boolean {
  return !popoutWindow && !showingAgents && !threadListOnly && !threadsSectionShown
}
