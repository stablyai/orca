import { findRepoOfTwinSafeWorktree } from '@/store/repos/repo-host-identity'
import type { Repo } from '#shared/repository/repo-types'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { getWorktreeVisitTimestamp } from '@/lib/workspace/activation/worktree-visit-recency'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { findPendingWorktreeCreationId } from '@/lib/workspace/creation/pending-worktree-creation'
import { isWorkspacePausedForMove } from '@/lib/workspace/sleep/move-paused-workspaces'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { useAppStore } from '@/store/index'
import { getDeleteStateForWorktreeHost } from '@/store/slices/worktrees/teardown/worktree-delete-state-host-match'
import type { AppState } from '@/store/types'
import { isTopLevelBotWorkspace } from '#shared/bots/workspaces/bot-homes'
import { relativePathInsideRoot } from '#shared/file-access/cross-platform-path'
import { getFolderWorkspaceWorktree } from '#shared/folder-workspaces/folder-workspace-worktree'
import { parseExactHostId } from '#shared/window-ownership/window-claim-codec'
import type { WindowWorkspaceRef } from '#shared/window-ownership/window-claims'
import { compareDisplayName } from '#shared/worktree/display-name-order'
import { isWorktreeRetiredByRemoval } from '#shared/worktree/removal/removal-visibility'
import type { Worktree } from '#shared/worktree/types'
import { blockedFolderWorkspace } from './folder-workspace-taking-tabs'
import { workspaceTabCanLeave } from './move-tab-to-workspace'

type TabMoveTarget = Worktree & { project?: string }

/** The path of a server's file. The server opens it only in a workspace that holds it, or by the grant its
 *  terminal gave, so its tab can't go anywhere else. */
function serverFilePath(state: AppState, from: WindowWorkspaceRef, tabId: string): string | null {
  const tab = state.unifiedTabsByWorktree[from.workspaceKey]?.find(({ id }) => id === tabId)
  return tab?.contentType === 'editor' && runtimeEnvironmentIdUnlessTwin(state, from.workspaceKey)
    ? (state.openFiles.find(({ id }) => id === tab.entityId)?.filePath ?? null)
    : null
}

function* targetsFrom(
  state: AppState,
  from: WindowWorkspaceRef,
  tabId: string
): Generator<Worktree> {
  const heldPath = serverFilePath(state, from, tabId)
  const takesTabs = (row: Worktree): boolean =>
    row.id !== from.workspaceKey &&
    (heldPath === null || relativePathInsideRoot(row.path, heldPath) !== null) &&
    !row.isArchived &&
    !row.isBare &&
    !isWorktreeRetiredByRemoval(row) &&
    !isTopLevelBotWorkspace(row) &&
    !isWorkspacePausedForMove(row.id) &&
    !getDeleteStateForWorktreeHost(
      // A folder's own row does not name the host its project gives it.
      { id: row.id, hostId: from.hostId },
      state.deleteStateByWorktreeId
    )?.isDeleting &&
    !findPendingWorktreeCreationId(state.pendingWorktreeCreations, row.id)
  for (const rows of Object.values(selectWorktreesByRepo(state))) {
    for (const row of rows) {
      const hostId =
        parseExactHostId(row.hostId) ?? getResolvedExecutionHostIdForWorktree(state, row.id)
      if (hostId === from.hostId && takesTabs(row)) {
        yield row
      }
    }
  }
  const tab = state.unifiedTabsByWorktree[from.workspaceKey]?.find(({ id }) => id === tabId)
  // Main moves what runs in a tab only between git worktrees.
  if (tab?.contentType !== 'editor') {
    return
  }
  for (const folder of selectFolderWorkspaces(state)) {
    const row = getFolderWorkspaceWorktree(folder)
    const hostId =
      folder.executionHostId ?? getResolvedExecutionHostIdForWorktree(state, row.id) ?? row.hostId
    if (
      hostId === from.hostId &&
      takesTabs(row) &&
      !blockedFolderWorkspace(state, { hostId, workspaceKey: row.id })
    ) {
      yield row
    }
  }
}

/** The project a new workspace for the tab would belong to. */
export function tabMoveProject(from: WindowWorkspaceRef, tabId: string): Repo | null {
  const state = useAppStore.getState()
  if (serverFilePath(state, from, tabId) !== null) {
    return null
  }
  const source = state.getKnownWorktreeById(from.workspaceKey, from.hostId)
  return source ? (findRepoOfTwinSafeWorktree(state.repos, source) ?? null) : null
}

/** Stops at the first one, so a menu can ask without listing every workspace. */
export function canMoveTabToAnotherWorkspace(worktreeId: string, tabId: string): boolean {
  const from = workspaceTabCanLeave(worktreeId, tabId)
  return (
    from !== null &&
    (tabMoveProject(from, tabId) !== null ||
      !targetsFrom(useAppStore.getState(), from, tabId).next().done)
  )
}

/** The workspaces on its host a tab can go to, last visited first, then most recently active. */
export function listTabMoveTargets(worktreeId: string, tabId: string): TabMoveTarget[] {
  const from = workspaceTabCanLeave(worktreeId, tabId)
  if (!from) {
    return []
  }
  const state = useAppStore.getState()
  const names = new Map(state.repos.map(({ id, displayName }) => [id, displayName]))
  const groupNames = new Map(state.projectGroups.map(({ id, name }) => [id, name]))
  const groupOfFolder = new Map(
    selectFolderWorkspaces(state).map((folder) => [
      getFolderWorkspaceWorktree(folder).id,
      folder.projectGroupId
    ])
  )
  const visits = state.lastVisitedAtByWorktreeId
  const visitedAt = ({ id }: Worktree): number =>
    getWorktreeVisitTimestamp(visits, { id, hostId: from.hostId }) ?? 0
  const targets = new Map(
    [...targetsFrom(state, from, tabId)].map((row): [string, TabMoveTarget] => {
      const project = names.get(row.repoId) ?? groupNames.get(groupOfFolder.get(row.id) ?? '')
      return [row.id, project && project !== row.displayName ? { ...row, project } : row]
    })
  )
  return [...targets.values()].sort(
    (a, b) =>
      visitedAt(b) - visitedAt(a) ||
      b.lastActivityAt - a.lastActivityAt ||
      compareDisplayName(a.displayName, b.displayName)
  )
}
