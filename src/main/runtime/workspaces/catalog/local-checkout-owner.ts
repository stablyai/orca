import { realpath } from 'node:fs/promises'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import { resolveGitCommonDirectory } from '../../../../shared/git/metadata/git-common-directory'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../shared/repository/repo-types'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { wslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { WORKTREE_SCAN_ADMIN_FINGERPRINT_TIMEOUT_MS } from './worktree-scan-admin-budget'

/** The local repo whose Git directory the checkout named by an `id:` or `path:` selector shares, read from disk. */
export async function findLocalCheckoutOwner(
  selector: string,
  repos: readonly Repo[]
): Promise<{ repo: Repo; checkoutPath: string } | null> {
  const id = selector.startsWith('id:') ? splitWorktreeIdForFilesystem(selector.slice(3)) : null
  const checkoutPath = selector.startsWith('path:') ? selector.slice(5) : id?.worktreePath
  const commonDirectory = checkoutPath && (await readCommonDirectory(checkoutPath))
  if (!commonDirectory) {
    return null
  }
  for (const repo of repos) {
    if (
      (!id || repo.id === id.repoId) &&
      !isFolderRepo(repo) &&
      getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
      (await readCommonDirectory(repo.path)) === commonDirectory
    ) {
      return { repo, checkoutPath }
    }
  }
  return null
}

function readCommonDirectory(checkoutPath: string): Promise<string | null> {
  // Reading a WSL share would boot its stopped distro.
  if (wslDistroForPath(checkoutPath)) {
    return Promise.resolve(null)
  }
  return withTimeout(
    resolveGitCommonDirectory(checkoutPath).then((dir) => (dir ? realpath(dir) : null)),
    WORKTREE_SCAN_ADMIN_FINGERPRINT_TIMEOUT_MS,
    null
  )
}
