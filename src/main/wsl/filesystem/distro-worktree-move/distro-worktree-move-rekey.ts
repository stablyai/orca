/** The saved state of a worktree whose branch and files are in their new folder. */
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import { toWindowsWslUncPath, wslUncPathToLinux } from '../../../../shared/file-access/wsl-paths'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import type { MovedFolders } from '../../../../shared/wsl-move/moved-folder-path'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../../../shared/workspace/identity/workspace-scope'
import { splitWorktreeId } from '../../../../shared/worktree/id'
import { forgottenPathUpdate } from '../../../persistence/tracking-repos/forgotten-path-update'
import { rekeyMovedWorktrees } from '../moved-worktree-rekey'
import type { SavedStateRekey } from '../saved-state-rekey'
import type { DistroWorktreeMove } from './distro-worktree-move-journal'

export type MovedDistroWorktree = Pick<
  DistroWorktreeMove,
  'distro' | 'repoId' | 'oldPath' | 'targetPath' | 'targetInDistro' | 'stayed'
>

export function movedFoldersOf(move: MovedDistroWorktree, stayed: readonly string[]): MovedFolders {
  return {
    distro: move.distro,
    moved: [{ from: move.oldPath, to: move.targetPath, toInDistro: move.targetInDistro }],
    stayed
  }
}

/** Safe to repeat. The old folder stays on disk, so it is remembered as removed from Orca. */
export function rekeyDistroWorktree(
  saved: PersistedState,
  move: MovedDistroWorktree
): SavedStateRekey & { stayed: string[] } {
  const { distro, repoId, oldPath, targetPath } = move
  const oldFolder = toWindowsWslUncPath(oldPath, distro)
  // Out before the re-key, which would else hide the new folder in the old one's place.
  const visible = withForgottenPaths(saved, repoId, [oldFolder, targetPath], 'release')
  const stayed = new Set([...move.stayed, ...savedCheckouts(saved, distro)])
  stayed.delete(oldPath)
  const { state, worktreeIds } = rekeyMovedWorktrees(visible, {
    repoIds: [repoId],
    folders: movedFoldersOf(move, [...stayed])
  })
  return {
    state: withForgottenPaths(state, repoId, [oldFolder], 'forget'),
    worktreeIds,
    stayed: [...stayed]
  }
}

/**
 * Agents look their conversation up by folder, so one that sleeps, or a chat, could not go on in
 * the new one. Null when there is none; otherwise the open chats by name.
 */
export function findResumableAgents(
  { workspaceSession }: PersistedState,
  worktreeIds: ReadonlySet<string>
): { openChats: string[] } | null {
  const sleeps = Object.values(workspaceSession.sleepingAgentSessionsByPaneKey ?? {}).some(
    ({ worktreeId }) => worktreeIds.has(worktreeId)
  )
  const openChats = Object.entries(workspaceSession.unifiedTabs ?? {})
    .filter(([owner]) => worktreeIds.has(normalizeWorkspaceSessionKeyToWorkspaceId(owner)))
    .flatMap(([, tabs]) => tabs)
    .filter(({ contentType }) => contentType === 'agent-session')
    .map(({ customLabel, label }) => customLabel || label)
  return sleeps || openChats.length > 0 ? { openChats } : null
}

/**
 * Every checkout saved state names in the distro, also hidden or forgotten ones Git no longer
 * lists: one inside the old folder stays there with its files.
 */
function savedCheckouts(saved: PersistedState, distro: string): string[] {
  const { tabsByWorktree, unifiedTabs, openFilesByWorktree } = saved.workspaceSession
  const ids = [
    ...Object.keys(saved.worktreeMeta),
    ...[tabsByWorktree, unifiedTabs, openFilesByWorktree]
      .flatMap((byOwner) => Object.keys(byOwner ?? {}))
      .map(normalizeWorkspaceSessionKeyToWorkspaceId)
  ]
  const folders = [
    ...ids.flatMap((id) => splitWorktreeId(id)?.worktreePath ?? []),
    ...saved.repos.flatMap((repo) =>
      isFolderRepo(repo)
        ? []
        : [
            repo.path,
            ...(repo.forgottenWorktreePaths ?? []),
            ...(repo.importedExternalWorktreePaths ?? [])
          ]
    )
  ]
  return folders.flatMap((folder) => wslUncPathToLinux(folder, distro) ?? [])
}

function withForgottenPaths(
  state: PersistedState,
  repoId: string,
  paths: readonly string[],
  action: 'forget' | 'release'
): PersistedState {
  return {
    ...state,
    repos: state.repos.map((repo) =>
      repo.id === repoId && getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
        ? { ...repo, ...forgottenPathUpdate(repo, paths, action) }
        : repo
    )
  }
}
