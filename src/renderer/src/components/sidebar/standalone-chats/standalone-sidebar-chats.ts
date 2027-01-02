import type { ClosedChatTabSnapshot } from '@/store/slices/tabs/recently-closed-chat-tabs'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import type { AgentStatusEntry, AgentType } from '#shared/agent-status/contracts/agent-status-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import {
  getFolderWorkspaceHostIdentity,
  getFolderWorkspaceWorktree,
  getFolderWorkspaceWorktreeHostId
} from '#shared/folder-workspaces/folder-workspace-worktree'
import { isThreadHomeRequestOrGroup } from '#shared/folder-workspaces/thread-home'
import {
  withoutRelayedWslCopies,
  type RelayedWslCopies
} from '#shared/remote-runtime/relay/relayed-wsl-listed-copies'
import { withoutPoppedOutFolderWorkspaces } from '#shared/sidebar-list/windows/popped-out-workspace-filter'
import type { WindowOwnershipLookup } from '#shared/window-ownership/window-ownership-lookup'
import {
  EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT,
  isFolderWorkspaceFromOtherDevice
} from '#shared/workspace-view/workspace-creator-visibility'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { Tab, TabGroup } from '#shared/workspace-layout/tab-groups/tab-types'
import type { SavedThread } from '../threads/thread-record'
import { isSharedThreadHome } from '../worktree-list/listing/no-project-rows'
import {
  buildFolderChat,
  buildSharedHomeTabChats,
  compareStandaloneChats
} from './standalone-chat-row-builder'

export type StandaloneSidebarChatStatus = 'needs-input' | 'working' | 'idle'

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
  readonly reopenableThread: SavedThread | null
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
  readonly groupsByWorktree?: Readonly<Record<string, readonly TabGroup[] | undefined>>
  readonly activeGroupIdByWorktree?: Readonly<Record<string, string | undefined>>
  readonly savedThreadsByWorkspaceHost?: ReadonlyMap<string, SavedThread>
  readonly recentlyClosedChatTabsByWorktree?: Readonly<
    Record<string, readonly ClosedChatTabSnapshot[] | undefined>
  >
  readonly agentStatusByPaneKey?: ReadonlyMap<string, AgentStatusEntry>
  readonly acknowledgedAgentsByPaneKey?: Readonly<Record<string, number | undefined>>
  readonly runtimeAgentOrchestrationByPaneKey?: Readonly<Record<string, unknown>>
  readonly botHomeIdentities?: ReadonlySet<string>
  readonly botHomeFolderIds?: ReadonlySet<string>
  readonly visibleHostIds?: ReadonlySet<ExecutionHostId> | null
  readonly hidePoppedOutWorkspaces?: boolean
  readonly windowOwnership?: WindowOwnershipLookup
  readonly thisWindowKey?: string
  readonly hideWorkspacesFromOtherDevices?: boolean
  readonly pairedDeviceIdsByEnvironment?: ReadonlyMap<string, string>
  readonly relayedWslCopies?: RelayedWslCopies
  readonly chatNamesBySessionId?: ReadonlyMap<string, string>
  readonly activeWorkspaceKey?: string | null
  readonly activeWorkspaceExecutionHostId?: ExecutionHostId | null
  readonly activeTabId?: string | null
  readonly untitledLabel: string
}

function isStandaloneChatFolder(
  folder: FolderWorkspace,
  hostId: ExecutionHostId,
  input: Pick<
    StandaloneSidebarChatsInput,
    | 'botHomeIdentities'
    | 'botHomeFolderIds'
    | 'visibleHostIds'
    | 'hideWorkspacesFromOtherDevices'
    | 'pairedDeviceIdsByEnvironment'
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
  if (
    input.hideWorkspacesFromOtherDevices &&
    isFolderWorkspaceFromOtherDevice(
      folder,
      input.pairedDeviceIdsByEnvironment ?? EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT
    )
  ) {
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
  const ownedHere = withoutPoppedOutFolderWorkspaces(
    candidates,
    input.hidePoppedOutWorkspaces === true,
    input.windowOwnership,
    input.thisWindowKey
  )
  const deduped = [
    ...withoutRelayedWslCopies(ownedHere, getFolderWorkspaceHostIdentity, input.relayedWslCopies)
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

function sameSavedThread(a: SavedThread | null, b: SavedThread | null): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b) {
    return false
  }
  return (
    a.key === b.key &&
    a.host === b.host &&
    a.workspace === b.workspace &&
    a.chat === b.chat &&
    a.provider === b.provider &&
    a.agent === b.agent &&
    a.at === b.at
  )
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
    a.createdAt === b.createdAt &&
    sameSavedThread(a.reopenableThread, b.reopenableThread)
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
