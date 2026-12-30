import type { Repo } from '../../../../shared/repository/repo-types'
import type { Store } from '../../../persistence/loading-store/store'
import type { LocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import { resolveRegisteredWorktreePath } from '../../../workspaces/authorized-roots/registered-worktree-roots-cache'
import {
  getLocalGitOptionsForRegisteredWorktree,
  getLocalGitOptionsForRepo,
  getLocalRepoForRegisteredWorktree
} from '../../../workspaces/execution-host/local-worktree-runtime-options'
import {
  assertWslUncPathRunning,
  noteWslDistroWokenForPath,
  runAsWslUserAct,
  wslDistrosForPath
} from '../../../wsl/filesystem/wsl-unc-access-gate'
import { refreshWslMappedDriveForUserAct } from '../../../wsl/filesystem/wsl-mapped-drive-share'
import { broadcastWhenRefusedWslDistroRuns } from '../../preflight/preflight-wsl-refusal-retry'
import { wslDistrosInUseBy } from '../wsl-distro-still-used'
import { findCompanionGitMember } from '../../../runtime/workspaces/task-folder/project-worktree-companion-actions'

/**
 * Resolves a registered worktree and runs its Git read, refusing first when that would boot a
 * stopped WSL distro. `wake` marks a user act (opening a diff, Refresh) that may start it.
 * `taskFolderWorktreeId` also admits a Git member checkout recorded in that Task Folder workspace.
 */
export async function readWorktreeGitUnlessWslStopped<T>(
  store: Store,
  requestedPath: string,
  wake: boolean | undefined,
  read: (
    worktreePath: string,
    gitOptions: LocalProjectWorktreeGitOptions,
    repo: Repo | undefined
  ) => Promise<T>,
  taskFolderWorktreeId?: string
): Promise<T> {
  const wakeDistros = wake ? await wslWakeDistrosForWorktree(store, requestedPath) : []
  const actStartedAt = performance.now()
  const result = await runAsWslUserAct(wakeDistros, async () => {
    // Resolving the path realpaths a UNC root, which boots the distro on its own.
    await assertWslUncPathRunning(requestedPath)
    const member = taskFolderWorktreeId
      ? findCompanionGitMember(store, taskFolderWorktreeId, requestedPath)
      : undefined
    const worktreePath = member
      ? member.checkoutPath
      : await resolveRegisteredWorktreePath(requestedPath, store)
    const repo = getLocalRepoForRegisteredWorktree(store, requestedPath, worktreePath)
    const gitOptions = getLocalGitOptionsForRepo(store, repo)
    await assertWslUncPathRunning(worktreePath, gitOptions.wslDistro)
    return read(worktreePath, gitOptions, repo)
  }).catch((error: unknown) => {
    void broadcastWhenRefusedWslDistroRuns(error, {
      key: 'git-read',
      inUse: wslDistrosInUseBy(store)
    })
    throw error
  })
  for (const distro of wakeDistros) {
    noteWslDistroWokenForPath(requestedPath, distro, actStartedAt)
  }
  return result
}

/**
 * The distros a user act's Git read of a registered worktree may start: the one its (mapped) path
 * lives in and the one its Git runs in, after re-reading a drive remapped since its saved answer.
 */
export async function wslWakeDistrosForWorktree(store: Store, path: string): Promise<string[]> {
  await refreshWslMappedDriveForUserAct(path)
  return wslDistrosForPath(
    path,
    getLocalGitOptionsForRegisteredWorktree(store, path, path).wslDistro
  )
}
