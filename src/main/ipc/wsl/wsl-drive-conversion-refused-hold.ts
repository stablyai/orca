/** Offline, a drive project that can't open at its drive path has no way back, so it keeps the bridge online. */
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { wslUncDrivePathToWindows } from '#shared/file-access/wsl-paths'
import type {
  WslDriveUncConversionBlocker,
  WslDriveUncConversionRequest,
  WslDriveUncConversionResult
} from '#shared/wsl-move/wsl-drive-unc-conversion-types'
import type { Store } from '../../persistence/loading-store/store'
import { noteWslDriveConversion } from '../../wsl/host-lifecycle/setup-failures/wsl-host-setup-failures'

/** Not what a retry, Git for Windows or a fixed worktree solves, nor a folder already open at its drive path. */
function forGood(blocker: WslDriveUncConversionBlocker): boolean {
  switch (blocker.kind) {
    case 'not-convertible':
      return blocker.reason !== 'duplicate-windows-project'
    case 'state-conflict':
      return true
    case 'wsl-authored-worktrees':
      return (
        !blocker.records?.length || blocker.records.some(({ reason }) => reason === 'out-of-reach')
      )
    case 'conversion-pending':
    case 'drive-mounts-unreadable':
    case 'windows-git-missing':
    case 'worktree-links-unreadable':
      return false
  }
}

export function noteDriveConversionResult(
  { distro, repoIds, folderWorkspaceIds = [] }: WslDriveUncConversionRequest,
  result: WslDriveUncConversionResult,
  store: Pick<Store, 'getRepos' | 'getFolderWorkspaces'>
): void {
  const refused = result.outcome === 'refused' && result.blockers.some(forGood)
  // A passing refusal may come before the check that refused for good; a restart may still fail.
  if (!refused && (result.outcome === 'refused' || result.outcome === 'restarting')) {
    return
  }
  const paths = [
    ...store
      .getRepos()
      .filter(
        (repo) =>
          repoIds.includes(repo.id) && getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
      )
      .map(({ path }) => path),
    ...store
      .getFolderWorkspaces()
      .filter(({ id }) => folderWorkspaceIds.includes(id))
      .map(({ folderPath }) => folderPath)
  ].filter((path) => wslUncDrivePathToWindows(path, distro) !== null)
  void noteWslDriveConversion(distro, paths, refused)
}
