import { isFloatingWorkspaceId } from '../../../../../../shared/workspace/identity/floating-workspace-worktree'
import { resolveWorkspaceDirectories } from '@/lib/workspace/paths/workspace-directory'
import type { WorkspaceDirectoryState } from '@/lib/workspace/paths/workspace-directory'
import { firstRegisteredStructuredChatTab } from '@/lib/agent-session/tab-identity/structured-chat-tab-index'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { StructuredSessionLaunchDirectory } from '@/store/slices/agent-status/structured-sessions/structured-session-launch-directories'

type NativeChatDirectoryTab = {
  id: string
  entityId?: string
  contentType?: string
  agentSessionAgent?: unknown
}

export type NativeChatTabDirectoryState = WorkspaceDirectoryState & {
  unifiedTabsByWorktree?: Record<string, readonly NativeChatDirectoryTab[]>
  structuredSessionLaunchDirectoryByTabId?: Record<string, StructuredSessionLaunchDirectory>
}

export type NativeChatTabDirectoryResolution =
  | { status: 'resolved'; directory: string; taskFolderRoot: string | null }
  /** A floating structured chat whose pinned folder the status feed has not delivered yet. */
  | { status: 'awaiting-pin' }
  | { status: 'unavailable' }

/** Use the host-pinned directory for floating structured chats; settings can move after launch. Other tabs resolve by workspace id. */
export function resolveNativeChatTabDirectoryResolution(
  state: NativeChatTabDirectoryState,
  tabId: string,
  worktreeId: string,
  executionHostId?: ExecutionHostId | null
): NativeChatTabDirectoryResolution {
  const structuredTab = isFloatingWorkspaceId(worktreeId)
    ? // The status bridge's own predicate, so no tab waits on a pin it never mirrors.
      firstRegisteredStructuredChatTab(state.unifiedTabsByWorktree?.[worktreeId], tabId)
    : undefined
  if (!structuredTab) {
    const resolved = resolveWorkspaceDirectories(state, worktreeId, executionHostId)
    return resolved
      ? {
          status: 'resolved',
          directory: resolved.worktreePath,
          taskFolderRoot: resolved.taskFolderRoot
        }
      : { status: 'unavailable' }
  }
  // Why: a floating chat only runs on the local host, so no other host holds its folder.
  if (executionHostId && executionHostId !== 'local') {
    return { status: 'unavailable' }
  }
  const pinned = state.structuredSessionLaunchDirectoryByTabId?.[tabId]
  // A missing pin may still be loading; settings cannot prove where this session runs.
  return pinned && pinned.sessionId === structuredTab.entityId
    ? { status: 'resolved', directory: pinned.launchDirectory, taskFolderRoot: null }
    : { status: 'awaiting-pin' }
}

export function resolveNativeChatTabDirectory(
  state: NativeChatTabDirectoryState,
  tabId: string,
  worktreeId: string,
  executionHostId?: ExecutionHostId | null
): string | null {
  const resolution = resolveNativeChatTabDirectoryResolution(
    state,
    tabId,
    worktreeId,
    executionHostId
  )
  return resolution.status === 'resolved' ? resolution.directory : null
}

/** The folder a worktree or folder chat runs in when its host pinned one inside the workspace (a
 *  conversation adopted from a sub-folder). Relative paths in that chat name files there, while
 *  file operations stay addressed from the workspace directory. Floating chats resolve above. */
export function resolveNativeChatSessionFolder(
  state: Pick<
    NativeChatTabDirectoryState,
    'unifiedTabsByWorktree' | 'structuredSessionLaunchDirectoryByTabId'
  >,
  tabId: string,
  worktreeId: string
): string | null {
  if (isFloatingWorkspaceId(worktreeId)) {
    return null
  }
  const tab = firstRegisteredStructuredChatTab(state.unifiedTabsByWorktree?.[worktreeId], tabId)
  const pinned = state.structuredSessionLaunchDirectoryByTabId?.[tabId]
  return tab && pinned && pinned.sessionId === tab.entityId ? pinned.launchDirectory : null
}
