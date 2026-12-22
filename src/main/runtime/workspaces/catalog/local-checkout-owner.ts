import { realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import {
  isMissingGitAdminEntry,
  readGitAdminFile,
  resolveGitCommonDirectory,
  type GitCommonDirectoryReader
} from '../../../../shared/git/metadata/git-common-directory'
import { resolveGitMetadataPath } from '../../../../shared/git/metadata/git-metadata-path'
import { parseGitdirMarkerPayload } from '../../../../shared/git/metadata/gitdir-marker-payload'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../shared/repository/repo-types'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { wslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { WORKTREE_SCAN_ADMIN_FINGERPRINT_TIMEOUT_MS } from './worktree-scan-admin-budget'

type CheckoutOwner = { repo: Repo; checkoutPath: string }

/** The local repo whose Git directory the checkout named by an `id:` or `path:` selector shares, read from disk. */
export function findLocalCheckoutOwner(
  selector: string,
  repos: readonly Repo[]
): Promise<CheckoutOwner | null> {
  // One budget for every read, so slow repos cannot add up.
  const signal = AbortSignal.timeout(WORKTREE_SCAN_ADMIN_FINGERPRINT_TIMEOUT_MS)
  return withTimeout(
    readCheckoutOwner(selector, repos, signal),
    WORKTREE_SCAN_ADMIN_FINGERPRINT_TIMEOUT_MS,
    null
  )
}

async function readCheckoutOwner(
  selector: string,
  repos: readonly Repo[],
  signal: AbortSignal
): Promise<CheckoutOwner | null> {
  const id = selector.startsWith('id:') ? splitWorktreeIdForFilesystem(selector.slice(3)) : null
  const checkoutPath = selector.startsWith('path:') ? selector.slice(5) : id?.worktreePath
  if (!checkoutPath) {
    return null
  }
  const touchable = (file: string): string => {
    signal.throwIfAborted()
    // Reading a WSL share would boot its stopped distro, and a local .git file can point into one.
    if (wslDistroForPath(file)) {
      throw new Error('wsl_path')
    }
    return file
  }
  const reader: GitCommonDirectoryReader = {
    statPath: async (file) => stat(touchable(file)),
    readPath: async (file) => readGitAdminFile(touchable(file), signal),
    join: path.join,
    resolvePath: (base, pointer) => resolveGitMetadataPath(base, pointer),
    parseMarker: parseGitdirMarkerPayload,
    isMissing: isMissingGitAdminEntry
  }
  const commonDirectoryOf = async (root: string): Promise<string | null> => {
    try {
      const directory = await resolveGitCommonDirectory(root, {}, reader)
      return directory && (await realpath(touchable(directory)))
    } catch {
      return null
    }
  }
  // Throws for a path without .git, which leaves out a Git directory passed as a checkout.
  await reader.statPath(path.join(checkoutPath, '.git'))
  const commonDirectory = await commonDirectoryOf(checkoutPath)
  if (!commonDirectory) {
    return null
  }
  for (const repo of repos) {
    if (
      (!id || repo.id === id.repoId) &&
      !isFolderRepo(repo) &&
      getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
      (await commonDirectoryOf(repo.path)) === commonDirectory
    ) {
      return { repo, checkoutPath }
    }
  }
  return null
}
