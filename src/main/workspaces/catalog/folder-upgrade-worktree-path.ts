import { realpathSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import type { Repo } from '../../../shared/repository/repo-types'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import {
  areWorktreePathsEqual,
  dedupeWorktreesByPath
} from '../../git/worktrees/catalog/worktree-path-comparison'

// Set by main and a backend core; a worker reads the snapshot's `wslBridgeOffline` instead.
let bridgeOfflinePath: (path: string) => boolean = () => false

export function setFolderUpgradeBridgeOfflineCheck(check: (path: string) => boolean): void {
  bridgeOfflinePath = check
}

/** An offline bridge project (slice 10) can't be re-read over 9P; keep the recorded upgrade. */
export function folderUpgradeBridgeOffline(repo: {
  path: string
  wslBridgeOffline?: boolean
}): boolean {
  return repo.wslBridgeOffline === true || bridgeOfflinePath(repo.path)
}

function stillNamesRegisteredCheckout(repo: Repo, gitRoot: string): boolean {
  if (areWorktreePathsEqual(repo.path, gitRoot)) {
    return true
  }
  if (getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
    return false
  }
  if (folderUpgradeBridgeOffline(repo)) {
    return true
  }
  try {
    // A symlink may have been retargeted since the upgrade.
    return areWorktreePathsEqual(realpathSync(repo.path), realpathSync(gitRoot))
  } catch {
    return false
  }
}

type FolderUpgradeRepo = Pick<
  Repo,
  'kind' | 'path' | 'folderUpgradeGitRootPath' | 'connectionId' | 'executionHostId'
> & { wslBridgeOffline?: boolean }

async function stillNamesRegisteredCheckoutAsync(
  repo: FolderUpgradeRepo,
  gitRoot: string
): Promise<boolean> {
  if (areWorktreePathsEqual(repo.path, gitRoot)) {
    return true
  }
  if (getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
    return false
  }
  if (folderUpgradeBridgeOffline(repo)) {
    return true
  }
  return sameLocalCheckout(repo.path, gitRoot)
}

export async function sameLocalCheckout(repoPath: string, gitRoot: string): Promise<boolean> {
  try {
    const [repoRealPath, gitRootRealPath] = await Promise.all([
      realpath(repoPath),
      realpath(gitRoot)
    ])
    return areWorktreePathsEqual(repoRealPath, gitRootRealPath)
  } catch {
    return false
  }
}

function rewriteFolderUpgradeWorktrees(
  repo: FolderUpgradeRepo,
  gitRoot: string,
  worktrees: GitWorktreeInfo[]
): GitWorktreeInfo[] {
  // Apply after raw Git caches: this repo's locator must not leak into another registration.
  return dedupeWorktreesByPath(
    worktrees.map((worktree) =>
      areWorktreePathsEqual(worktree.path, gitRoot) ? { ...worktree, path: repo.path } : worktree
    )
  )
}

export function preserveFolderUpgradeWorktreePath(
  repo: Repo,
  worktrees: GitWorktreeInfo[]
): GitWorktreeInfo[] {
  const gitRoot = repo.folderUpgradeGitRootPath
  if (
    repo.kind !== 'git' ||
    typeof gitRoot !== 'string' ||
    !gitRoot ||
    !stillNamesRegisteredCheckout(repo, gitRoot)
  ) {
    return worktrees
  }
  return rewriteFolderUpgradeWorktrees(repo, gitRoot, worktrees)
}

export async function preserveFolderUpgradeWorktreePathAsync(
  repo: FolderUpgradeRepo,
  worktrees: GitWorktreeInfo[]
): Promise<GitWorktreeInfo[]> {
  const gitRoot = repo.folderUpgradeGitRootPath
  if (
    repo.kind !== 'git' ||
    typeof gitRoot !== 'string' ||
    !gitRoot ||
    !(await stillNamesRegisteredCheckoutAsync(repo, gitRoot))
  ) {
    return worktrees
  }
  return rewriteFolderUpgradeWorktrees(repo, gitRoot, worktrees)
}
