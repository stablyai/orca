import type { Store } from '../../../persistence/loading-store/store'
import { getRepoDialableSshTargetId } from '../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { getLocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import { runAsWslUserAct, wslDistrosForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { refreshWslMappedDriveForUserAct } from '../../../wsl/filesystem/wsl-mapped-drive-share'
import { listDetectedWorktreesForCapturedRepo } from './detected-provider-listing'
import {
  findExactRepoOwner,
  isCapturedRepoCurrent
} from '../../../workspaces/catalog/worktree-host-ownership'

/** A clicked Retry is a user act: the scan may start the repo's stopped distro. Callers re-list after. */
export async function scanWorktreesStartingWslDistro(store: Store, repoId: string): Promise<void> {
  const repo = findExactRepoOwner(store, repoId)
  if (!repo || isFolderRepo(repo) || getRepoDialableSshTargetId(repo)) {
    return
  }
  // A drive remapped away from WSL since its saved answer must not be woken as the old distro.
  await refreshWslMappedDriveForUserAct(repo.path)
  // Both the drive's distro and the one its Git runs in: the scan's gates check each.
  const distros = wslDistrosForPath(
    repo.path,
    getLocalProjectWorktreeGitOptions(store, repo).wslDistro
  )
  if (distros.length === 0) {
    return
  }
  await runAsWslUserAct(distros, () =>
    listDetectedWorktreesForCapturedRepo(store, repo, () => isCapturedRepoCurrent(store, repo))
  )
}
