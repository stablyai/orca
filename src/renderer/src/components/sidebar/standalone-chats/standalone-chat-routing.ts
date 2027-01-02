import {
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { SavedThread } from '../threads/thread-record'
import type { StandaloneSidebarChat } from './standalone-sidebar-chats'

export type InlineRenameExitReason = 'enter' | 'escape' | 'blur'

type StandaloneChatActionTarget =
  | {
      readonly kind: 'folder'
      readonly hostId: ExecutionHostId
      readonly folderWorkspaceId: string
      readonly workspaceKey: string
      readonly tabId: string | null
      readonly sessionId: string | null
      readonly reopenableThread: SavedThread | null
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

export function standaloneChatOpenActionKind(
  chat: Pick<StandaloneSidebarChat, 'isOpen' | 'reopenableThread'>
): 'open' | 'reopen' {
  return !chat.isOpen && chat.reopenableThread !== null ? 'reopen' : 'open'
}

export function shouldRestoreRowFocusAfterRename(reason: InlineRenameExitReason): boolean {
  return reason === 'enter' || reason === 'escape'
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
    reopenableThread: chat.reopenableThread,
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
