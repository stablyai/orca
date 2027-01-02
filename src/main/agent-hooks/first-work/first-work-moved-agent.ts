import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { OptionalStorePartsPick } from '../../persistence/loading-store/store-parts'
import type { FirstWorkBranchRenameEvent } from './first-work-branch-rename-event'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import { movedPtyWorkspace } from '#shared/terminal/pty/lifecycle/moved-pty-workspace'
import { isPtySessionIdOwnedByWorktree } from '#shared/terminal/pty/lifecycle/pty-session-id-format'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'

type MovedAgentStore = Pick<RuntimeStore, 'getRepos' | 'getFolderWorkspace' | 'getWorktreeMeta'> &
  Partial<Pick<RuntimeStore, 'getAllWorktreeMeta' | 'getFolderWorkspaces'>> &
  OptionalStorePartsPick<{ sessions: 'getWorkspaceSession' }>

/** Whether an agent started in `folder` works in another known workspace. A folder of no known one
 *  is this workspace's own, spelled another way. */
export function isFolderOfOtherWorkspace(
  store: MovedAgentStore,
  worktreeId: string,
  folder: string
): boolean {
  const holds = (path: string | undefined) => !!path && isPathInsideOrEqual(path, folder)
  const pathOf = (id: string) => splitWorktreeIdForFilesystem(id)?.worktreePath
  const scope = parseWorkspaceKey(worktreeId)
  const holdsHere =
    scope?.type === 'folder'
      ? holds(store.getFolderWorkspace(scope.folderWorkspaceId)?.folderPath)
      : holds(pathOf(worktreeId)) || holds(store.getWorktreeMeta(worktreeId)?.taskFolderRoot)
  return (
    !holdsHere &&
    (store.getRepos().some((repo) => holds(repo.path)) ||
      Object.entries(store.getAllWorktreeMeta?.() ?? {}).some(
        ([id, meta]) => holds(pathOf(id)) || holds(meta.taskFolderRoot)
      ) ||
      (store.getFolderWorkspaces?.() ?? []).some(({ folderPath }) => holds(folderPath)))
  )
}

/** Whether the agent was moved here from another workspace, where it goes on working. */
export function isAgentOfOtherWorkspace(
  store: MovedAgentStore,
  worktreeId: string,
  { launchDirectory, paneKey }: FirstWorkBranchRenameEvent
): boolean {
  const pane = parsePaneKey(paneKey)
  const session = pane && store.parts?.sessions?.getWorkspaceSession?.()
  // A moved terminal that was started again still starts in its old folder.
  const tab = session?.tabsByWorktree[worktreeId]?.find(({ id }) => id === pane?.tabId)
  const folder = launchDirectory ?? tab?.startupCwd
  if (folder && isFolderOfOtherWorkspace(store, worktreeId, folder)) {
    return true
  }
  const ptyId = pane && session?.terminalLayoutsByTabId?.[pane.tabId]?.ptyIdsByLeafId?.[pane.leafId]
  return !!ptyId && !!movedPtyWorkspace(ptyId) && !isPtySessionIdOwnedByWorktree(ptyId, worktreeId)
}
