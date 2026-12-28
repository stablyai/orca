import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { WorktreeRemovalRecord } from '../../../workspaces/removal/worktree-removal-records'
import { getLocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import { distroWorktreeWorkMayStart } from '../../../git/worktrees/catalog/worktree-list-from-records'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { localRemovalRepo } from './runtime-interrupted-local-worktree-removal'

/** The stopped WSL distro an interrupted removal's Git would run in, or null when it may run now. */
export async function interruptedRemovalStoppedDistro(
  store: RuntimeStore,
  record: WorktreeRemovalRecord
): Promise<string | null> {
  const repo = localRemovalRepo(store, record.repoId)
  if (!repo) {
    return null
  }
  const { wslDistro } = getLocalProjectWorktreeGitOptions(store, repo)
  // The checkout may live in another distro than its repo; removing it touches both.
  const blocked =
    (await blockedWslDistroForPath(repo.path, wslDistro)) ??
    (await blockedWslDistroForPath(record.worktreePath, wslDistro))
  if (blocked) {
    return blocked.distro
  }
  // Its Git also looks into the project's other worktrees.
  const other = await distroWorktreeWorkMayStart(repo.path, wslDistro)
  // There is nothing to wait for when no distro can be named.
  return other === true ? null : other
}
