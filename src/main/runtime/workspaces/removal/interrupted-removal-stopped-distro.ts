import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { WorktreeRemovalRecord } from '../../../workspaces/removal/worktree-removal-records'
import { getLocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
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
  return blocked?.distro ?? null
}
