import { useAppStore } from '@/store/index'
import { onPairedWebClientHost } from '@/app-shell/platform/paired-web-client-host'
import { resolveOwner } from '@/lib/workspace/ownership/resolve-owner'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import type { AppState } from '@/store/types'
import { UNRESOLVED_OWNER_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { hostAuthorityFromOperationRoute } from '../../../../../../shared/execution-host/host-authority'
import { isPathInsideOrEqual } from '../../../../../../shared/file-access/cross-platform-path'
import { chatFolderFileReference } from '../../../../../../shared/native-chat/input/composer/native-chat-mention-folder'
import { findNativeChatTabOwnerWorktreeId } from '../../pane/ownership/native-chat-tab-owner'
import { findContainingWorkspaceOnHost } from '../../pane/routing/native-chat-external-workspace'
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
  const catalogState = {
    ...state,
    activeWorktreeId: null,
    activeWorkspaceExecutionHostId: null
  }
  const ownerMatch = resolveOwner(catalogState, {
    workspaceId: ownerWorktreeId,
    hostId: ownerHostId
  })
  if (ownerMatch.kind === 'ambiguous') {
    return null
  }
  const fallbackAuthority =
    ownerMatch.kind === 'missing'
      ? hostAuthorityFromOperationRoute(
          onPairedWebClientHost(state, { executionHostId: ownerHostId, runtimeEnvironmentId: null })
        )
      : null
  const ownerAuthority =
    ownerMatch.kind === 'resolved'
      ? ownerMatch.owner
      : fallbackAuthority && fallbackAuthority !== 'contradictory'
        ? fallbackAuthority
        : null
  if (!ownerAuthority) {
    return null
  }
  const externalWorkspace = findContainingWorkspaceOnHost(state, ownerAuthority, sessionFolder)
  return externalWorkspace
    ? {
        worktreeId: externalWorkspace.worktreeId,
        rootPath: externalWorkspace.rootPath,
        sessionFolder
      }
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
