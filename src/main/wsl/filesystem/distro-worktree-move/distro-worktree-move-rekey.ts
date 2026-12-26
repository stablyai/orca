/** The saved state of worktrees whose branches and files are in their new folders. */
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import { toWindowsWslUncPath } from '../../../../shared/file-access/wsl-paths'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import type { MovedFolders } from '../../../../shared/wsl-move/moved-folder-path'
import { forgottenPathUpdate } from '../../../persistence/tracking-repos/forgotten-path-update'
import { rekeyMovedWorktrees } from '../moved-worktree-rekey'
import type { SavedStateRekey } from '../saved-state-rekey'
import { WslDriveUncKeyCollisionError } from '../wsl-drive-unc-identity-rewrite'
import { withWindowsGit } from '../wsl-drive-unc-state-rewrite'
import type { DistroWorktreeMove, MovingDistroWorktree } from './distro-worktree-move-journal'
import { savedCheckouts } from './distro-worktree-saved-state'

export function movedFoldersOf(
  { distro, worktrees }: Pick<DistroWorktreeMove, 'distro' | 'worktrees'>,
  stayed: readonly string[]
): MovedFolders {
  return {
    distro,
    moved: worktrees
      .filter(({ keepsSavedState }) => !keepsSavedState)
      .map(({ oldPath, targetPath, targetInDistro }) => ({
        from: oldPath,
        to: targetPath,
        toInDistro: targetInDistro
      })),
    stayed
  }
}

export type DistroWorktreesRekey = SavedStateRekey &
  Pick<DistroWorktreeMove, 'worktrees' | 'stayed'>

/**
 * Every moved worktree's saved state, and the project on Git for Windows. Safe to repeat. A worktree
 * with other saved data under its new folder keeps both.
 */
export function rekeyDistroWorktrees(
  saved: PersistedState,
  move: Pick<DistroWorktreeMove, 'projectId' | 'distro' | 'worktrees' | 'stayed'>
): DistroWorktreesRekey {
  const { distro } = move
  const moved = new Set(move.worktrees.map(({ oldPath }) => oldPath))
  const stayed = [...new Set([...move.stayed, ...savedCheckouts(saved, distro)])].filter(
    (path) => !moved.has(path)
  )
  const worktreeIds = new Map<string, string>()
  let state = saved
  const worktrees = move.worktrees.map((worktree): MovingDistroWorktree => {
    if (worktree.keepsSavedState) {
      return worktree
    }
    try {
      const rekeyed = rekeyDistroWorktree(state, distro, worktree, stayed)
      state = rekeyed.state
      rekeyed.worktreeIds.forEach((to, from) => worktreeIds.set(from, to))
      return worktree
    } catch (error) {
      if (error instanceof WslDriveUncKeyCollisionError) {
        return { ...worktree, keepsSavedState: true }
      }
      throw error
    }
  })
  return {
    state: withProjectOnWindowsGit(state, move.projectId, distro),
    worktreeIds,
    worktrees,
    stayed
  }
}

/** The old folder stays on disk, so it is remembered as removed from Orca. */
function rekeyDistroWorktree(
  saved: PersistedState,
  distro: string,
  worktree: MovingDistroWorktree,
  stayed: readonly string[]
): SavedStateRekey {
  const { repoIds, oldPath, targetPath } = worktree
  // Git for Windows lists it as the record in the repo spells it, WSL Git's listing as a share path.
  const oldFolders = [toWindowsWslUncPath(oldPath, distro), oldPath]
  // Out before the re-key, which would else hide the new folder in the old one's place.
  const visible = withForgottenPaths(saved, repoIds, [...oldFolders, targetPath], 'release')
  const { state, worktreeIds } = rekeyMovedWorktrees(visible, {
    repoIds,
    folders: movedFoldersOf({ distro, worktrees: [worktree] }, stayed)
  })
  return { state: withForgottenPaths(state, repoIds, oldFolders, 'forget'), worktreeIds }
}

/** WSL Git can't follow the links Git for Windows wrote into the new folders. */
function withProjectOnWindowsGit(
  state: PersistedState,
  projectId: string,
  distro: string
): PersistedState {
  const project = state.projects.find(({ id }) => id === projectId)
  return project
    ? {
        ...state,
        projects: withWindowsGit(
          state.projects,
          state.repos,
          new Set(project.sourceRepoIds),
          distro
        )
      }
    : state
}

function withForgottenPaths(
  state: PersistedState,
  repoIds: readonly string[],
  paths: readonly string[],
  action: 'forget' | 'release'
): PersistedState {
  return {
    ...state,
    repos: state.repos.map((repo) =>
      repoIds.includes(repo.id) && getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
        ? { ...repo, ...forgottenPathUpdate(repo, paths, action) }
        : repo
    )
  }
}
