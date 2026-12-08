import type { Store } from '../../../persistence/loading-store/store'
import type { LocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import { resolveRegisteredWorktreePath } from '../../worktrees/removal/registered-worktree-roots-cache'
import { resolveTaskFolderMemberPath } from './task-folder-member-path'
import { getLocalGitOptionsForRegisteredWorktree } from '../../worktrees/local-worktree-runtime-options'
import {
  assertWslUncPathRunning,
  noteWslDistroWokenForPath,
  runAsWslUserAct,
  wslDistroForPath
} from '../../../wsl/filesystem/wsl-unc-access-gate'

/**
 * Resolves a registered worktree and runs its Git read, refusing first when that would boot a
 * stopped WSL distro (E9). `wake` marks a user act (opening a diff, Refresh) that may start it.
 */
export async function readWorktreeGitUnlessWslStopped<T>(
  store: Store,
  requestedPath: string,
  wake: boolean | undefined,
  read: (worktreePath: string, gitOptions: LocalProjectWorktreeGitOptions) => Promise<T>,
  worktreeId?: string
): Promise<T> {
  const wakeDistro = wake
    ? wslDistroForPath(
        requestedPath,
        getLocalGitOptionsForRegisteredWorktree(store, requestedPath, requestedPath).wslDistro
      )
    : null
  const result = await runAsWslUserAct(wakeDistro, async () => {
    // Resolving the path realpaths a UNC root, which boots the distro on its own.
    await assertWslUncPathRunning(requestedPath)
    const taskFolderRoot = worktreeId
      ? await resolveTaskFolderMemberPath(store, worktreeId, requestedPath)
      : undefined
    if (taskFolderRoot === null) {
      throw new Error('Access denied: path is not a member of the named task folder')
    }
    const worktreePath =
      taskFolderRoot ?? (await resolveRegisteredWorktreePath(requestedPath, store))
    const gitOptions = getLocalGitOptionsForRegisteredWorktree(store, requestedPath, worktreePath)
    await assertWslUncPathRunning(worktreePath, gitOptions.wslDistro)
    return read(worktreePath, gitOptions)
  })
  if (wakeDistro) {
    noteWslDistroWokenForPath(requestedPath, wakeDistro)
  }
  return result
}
