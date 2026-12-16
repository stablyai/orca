import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type { Repo } from '../../../shared/repository/repo-types'
import { composeWorktreeId } from '../../../shared/worktree/id'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { sameLocalCheckout } from './folder-upgrade-worktree-path'
import { LOCAL_WORKTREE_PATH_PROBE_TIMEOUT_MS } from './local-worktree-path-presence'

/** Keep an existing main checkout's tab and PTY keys after a case-only rename on macOS. */
export async function preserveRegisteredMainWorktreePath(
  store: Pick<RuntimeStore, 'peekWorktreeMetaForHost'> | null | undefined,
  repo: Repo,
  worktrees: GitWorktreeInfo[]
): Promise<GitWorktreeInfo[]> {
  const main = worktrees[0]
  if (
    process.platform !== 'darwin' ||
    !main?.isMainWorktree ||
    main.path === repo.path ||
    main.isBare ||
    repo.folderUpgradeGitRootPath ||
    isFolderRepo(repo) ||
    getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID ||
    main.path.toLowerCase() !== repo.path.toLowerCase() ||
    !store?.peekWorktreeMetaForHost
  ) {
    return worktrees
  }

  // Older registrations can already use Git's spelling. Never switch those or merge two identities.
  const registeredId = composeWorktreeId(repo.id, repo.path)
  const listedId = composeWorktreeId(repo.id, main.path)
  const existingInstance = (): string | undefined => {
    const meta = store.peekWorktreeMetaForHost?.(registeredId, LOCAL_EXECUTION_HOST_ID)
    if (
      !meta?.instanceId ||
      meta.archivedCheckout ||
      store.peekWorktreeMetaForHost?.(listedId, LOCAL_EXECUTION_HOST_ID)
    ) {
      return undefined
    }
    return meta.instanceId
  }
  const instanceId = existingInstance()
  if (
    !instanceId ||
    worktrees.some((row) => row !== main && areWorktreePathsEqual(row.path, repo.path)) ||
    !(await withTimeout(
      sameLocalCheckout(repo.path, main.path),
      LOCAL_WORKTREE_PATH_PROBE_TIMEOUT_MS,
      false
    )) ||
    existingInstance() !== instanceId
  ) {
    return worktrees
  }
  const rows = [...worktrees]
  rows[0] = { ...main, path: repo.path }
  return rows
}
