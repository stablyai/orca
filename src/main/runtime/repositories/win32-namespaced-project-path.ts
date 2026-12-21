import { win32 } from 'node:path'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type { Repo } from '../../../shared/repository/repo-types'

const NAMESPACED_UNC = /^[\\/]{2}[?.][\\/]UNC[\\/]/i
const NAMESPACED_DRIVE = /^[\\/]{2}[?.][\\/](?=[a-z]:[\\/])/i

/** `\\?\UNC\wsl.localhost\…` (or `\\.\`, either slash) is stored as `\\wsl.localhost\…`: every WSL path check knows that spelling. */
export function withoutWin32Namespace(path: string): string {
  if (process.platform !== 'win32') {
    return path
  }
  const stripped = path.replace(NAMESPACED_UNC, '\\\\').replace(NAMESPACED_DRIVE, '')
  // Windows leaves a namespaced path's `..` as written; resolve it the way the plain spelling is.
  return stripped === path ? path : win32.normalize(stripped)
}

/** Local Git projects saved namespaced before ingress canonicalisation; a folder project's workspace id holds its path. */
export function withoutWin32NamespacedGitRepoPaths(repos: Repo[]): Repo[] {
  return repos.map((repo) => {
    // Upgraded folders keep the folder workspace id, which also holds the path.
    if (
      isFolderRepo(repo) ||
      repo.folderUpgradeGitRootPath ||
      getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID
    ) {
      return repo
    }
    const path = withoutWin32Namespace(repo.path)
    return path === repo.path ? repo : { ...repo, path }
  })
}
