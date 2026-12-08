import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'
import { isDrivePath } from '../../../../../../shared/file-access/host-browse-paths'

/**
 * Whether a project offers its Windows/WSL runtime choice. Keyed on where the project lives, not on
 * where it runs now: a Windows-drive folder the WSL default sends into a distro needs this to come
 * back to Windows.
 */
export function showsProjectRuntimeSetting(
  repo: Pick<Repo, 'kind' | 'path' | 'connectionId' | 'executionHostId'>,
  windowsHost: boolean
): boolean {
  if (!windowsHost || getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
    return false
  }
  // A folder in a WSL share runs in its distro anyway; Git projects there keep their move rows.
  return !isFolderRepo(repo) || isDrivePath(repo.path)
}
