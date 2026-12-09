import type { Store } from '../../../persistence/loading-store/store'
import type { LocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import { resolveRegisteredWorktreePath } from '../../worktrees/removal/registered-worktree-roots-cache'
import { getLocalGitOptionsForRegisteredWorktree } from '../../worktrees/local-worktree-runtime-options'
import {
  assertWslUncPathRunning,
  noteWslDistroWokenForPath,
  runAsWslUserAct,
  wslDistrosForPath
} from '../../../wsl/filesystem/wsl-unc-access-gate'
import { refreshWslMappedDriveForUserAct } from '../../../wsl/filesystem/wsl-mapped-drive-share'

/**
 * Resolves a registered worktree and runs its Git read, refusing first when that would boot a
 * stopped WSL distro (E9). `wake` marks a user act (opening a diff, Refresh) that may start it.
 */
export async function readWorktreeGitUnlessWslStopped<T>(
  store: Store,
  requestedPath: string,
  wake: boolean | undefined,
  read: (worktreePath: string, gitOptions: LocalProjectWorktreeGitOptions) => Promise<T>
): Promise<T> {
  const wakeDistros = wake ? await wslWakeDistrosForWorktree(store, requestedPath) : []
  const result = await runAsWslUserAct(wakeDistros, async () => {
    // Resolving the path realpaths a UNC root, which boots the distro on its own.
    await assertWslUncPathRunning(requestedPath)
    const worktreePath = await resolveRegisteredWorktreePath(requestedPath, store)
    const gitOptions = getLocalGitOptionsForRegisteredWorktree(store, requestedPath, worktreePath)
    await assertWslUncPathRunning(worktreePath, gitOptions.wslDistro)
    return read(worktreePath, gitOptions)
  })
  for (const distro of wakeDistros) {
    noteWslDistroWokenForPath(requestedPath, distro)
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
