import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  createNormalizedPathInsideOrEqualMatcher,
  normalizeRuntimePathForComparison
} from '#shared/file-access/cross-platform-path'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getWorktreeGitIdentityDisplay } from '#shared/worktree/row-display/git-identity-display'
import {
  resolveNativeChatSessionFolder,
  type NativeChatTabDirectoryState
} from './native-chat-tab-directory'

/** The other workspace on the chat's host that holds the folder its agent runs in: a chat moved
 *  between workspaces keeps its folder. Null when that is the chat's own workspace or unknown. */
export function findNativeChatMovedCheckout(
  state: NativeChatTabDirectoryState,
  tabId: string,
  worktreeId: string,
  executionHostId: ExecutionHostId | null
): NonNullable<ReturnType<typeof findKnownWorktreeById>> | null {
  const pinned = resolveNativeChatSessionFolder(state, tabId, worktreeId)
  if (!pinned || !executionHostId) {
    return null
  }
  const worktreesByRepo = selectWorktreesByRepo(state)
  const folderWorkspaces = selectFolderWorkspaces(state)
  const detectedWorktreesByRepo = selectDetectedWorktreesByRepo(state) ?? {}
  const catalog = {
    projectGroups: state.projectGroups,
    repos: state.repos,
    worktreesByRepo,
    detectedWorktreesByRepo,
    folderWorkspaces,
    floatingWorkspacePath: state.floatingWorkspacePath
  }
  const own = findKnownWorktreeById(catalog, worktreeId, executionHostId)
  if (!own) {
    return null
  }
  const folder = normalizeRuntimePathForComparison(pinned)
  const depthOf = (path: string) =>
    path && createNormalizedPathInsideOrEqualMatcher(path)(folder)
      ? normalizeRuntimePathForComparison(path).length
      : 0
  let deepest = depthOf(own.path)
  // A plain folder already lists the files of a checkout inside it.
  if (deepest > 0 && !getWorktreeGitIdentityDisplay(own)) {
    return null
  }
  const candidates = [
    ...Object.values(worktreesByRepo).flat(),
    // A chat keeps working in its checkout after that is hidden from the sidebar.
    ...Object.values(detectedWorktreesByRepo).flatMap(({ worktrees }) =>
      worktrees.filter((row) => !row.visible)
    ),
    // A folder workspace nested in the chat's own workspace shows the same tree, not another checkout.
    ...(deepest > 0
      ? []
      : folderWorkspaces.map(({ id, folderPath }) => ({
          id: folderWorkspaceKey(id),
          path: folderPath
        })))
  ]
  let holder: typeof own | null = null
  for (const { id, path } of candidates) {
    const depth = depthOf(path)
    if (depth <= deepest) {
      continue
    }
    const row = findKnownWorktreeById(catalog, id, executionHostId)
    if (row?.path === path) {
      deepest = depth
      holder = row
    }
  }
  return holder
}
