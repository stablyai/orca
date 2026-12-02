import { useAppStore } from '@/store/index'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { AppState } from '@/store/types'
import { UNRESOLVED_OWNER_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import {
  isPathInsideOrEqual,
  normalizeRuntimePathForComparison
} from '../../../../../../shared/file-access/cross-platform-path'
import { chatFolderFileReference } from '../../../../../../shared/native-chat/input/composer/native-chat-mention-folder'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { findNativeChatTabOwnerWorktreeId } from '../../pane/ownership/native-chat-tab-owner'
import {
  resolveNativeChatSessionFolder,
  resolveNativeChatTabDirectory,
  type NativeChatTabDirectoryState
} from '../../pane/routing/native-chat-tab-directory'

export type NativeChatMentionWorkspaceState = Omit<
  NativeChatTabDirectoryState,
  'unifiedTabsByWorktree'
> &
  WorktreeRuntimeOwnerState &
  Pick<AppState, 'tabsByWorktree'> & {
    unifiedTabsByWorktree?: AppState['unifiedTabsByWorktree']
  }

export type NativeChatMentionWorkspaceTarget = {
  worktreeId: string
  rootPath: string | null
  sessionFolder: string | null
}

/** Resolves the workspace whose files `@` lists and formats against, following an external `launchDirectory`
 *  when a chat (e.g. a bot session) runs outside its tab's home workspace on the same execution host. */
export function resolveNativeChatMentionWorkspace(
  state: NativeChatMentionWorkspaceState,
  tabId: string,
  structuredWorktreeId?: string
): NativeChatMentionWorkspaceTarget | null {
  const ownerWorktreeId = structuredWorktreeId ?? findNativeChatTabOwnerWorktreeId(state, tabId)
  if (!ownerWorktreeId) {
    return null
  }
  const ownerHostId = getKnownExecutionHostIdForWorktree(state, ownerWorktreeId)
  if (!ownerHostId || ownerHostId === UNRESOLVED_OWNER_HOST_ID) {
    return null
  }
  const sessionFolder = resolveNativeChatSessionFolder(state, tabId, ownerWorktreeId)
  const ownerPath = resolveNativeChatTabDirectory(state, tabId, ownerWorktreeId, ownerHostId)
  if (!sessionFolder || (ownerPath && isPathInsideOrEqual(ownerPath, sessionFolder))) {
    return { worktreeId: ownerWorktreeId, rootPath: ownerPath, sessionFolder }
  }
  let bestWorktreeId: string | null = null
  let bestRootPath: string | null = null
  let bestKeyLength = -1
  for (const worktrees of Object.values(selectWorktreesByRepo(state))) {
    for (const worktree of worktrees) {
      if (
        worktree.path &&
        getKnownExecutionHostIdForWorktree(state, worktree.id) === ownerHostId &&
        isPathInsideOrEqual(worktree.path, sessionFolder)
      ) {
        const keyLength = normalizeRuntimePathForComparison(worktree.path).length
        if (keyLength > bestKeyLength) {
          bestWorktreeId = worktree.id
          bestRootPath = worktree.path
          bestKeyLength = keyLength
        }
      }
    }
  }
  for (const folder of selectFolderWorkspaces(state)) {
    const candidateKey = folderWorkspaceKey(folder.id)
    if (
      folder.folderPath &&
      getKnownExecutionHostIdForWorktree(state, candidateKey) === ownerHostId &&
      isPathInsideOrEqual(folder.folderPath, sessionFolder)
    ) {
      const keyLength = normalizeRuntimePathForComparison(folder.folderPath).length
      if (keyLength > bestKeyLength) {
        bestWorktreeId = candidateKey
        bestRootPath = folder.folderPath
        bestKeyLength = keyLength
      }
    }
  }
  return bestWorktreeId && bestRootPath
    ? { worktreeId: bestWorktreeId, rootPath: bestRootPath, sessionFolder }
    : null
}

/** The `@` token for a picked workspace file, written from the sub-folder the chat runs in; undefined
 *  keeps the workspace-relative default. Read at pick time, so typing subscribes to nothing. */
export function nativeChatFileMentionToken(tabId: string, path: string): string | undefined {
  const target = resolveNativeChatMentionWorkspace(useAppStore.getState(), tabId)
  return target?.sessionFolder && target.rootPath
    ? chatFolderFileReference(path, target.rootPath, target.sessionFolder)
    : undefined
}
