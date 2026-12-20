import { throwIfSignalAborted } from '../../../shared/concurrency/abort-signal-reason'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import {
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type { Repo } from '../../../shared/repository/repo-types'
import { composeWorktreeId } from '../../../shared/worktree/id'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import type { Store } from '../../persistence/loading-store/store'
import { resolveWorktreeScanRuntime } from '../../runtime/workspaces/catalog/runtime-worktree-scan-cache'
import { peekWorktreeCatalog } from './repo-worktree-catalog-owner'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { WorktreeCatalogOutcome } from './repo-worktree-catalog-observation'
import { sameLocalCheckout } from './folder-upgrade-worktree-path'
import { LOCAL_WORKTREE_PATH_PROBE_TIMEOUT_MS } from './local-worktree-path-presence'

type WorktreeIdentityStore =
  | Pick<RuntimeStore, 'peekWorktreeMetaForHost' | 'getRepoForHost'>
  | null
  | undefined

/** Keep Git's root for path-based callers even when the catalog retains an existing workspace ID. */
export async function localWorktreeCatalogRows(
  store: WorktreeIdentityStore,
  repo: Repo,
  listed: GitWorktreeInfo[],
  checkingMainPath?: (rows: GitWorktreeInfo[]) => void
): Promise<WorktreeCatalogOutcome> {
  const worktrees = await preserveRegisteredMainWorktreePath(store, repo, listed, checkingMainPath)
  const gitMainPath = listed[0]?.path
  return {
    kind: 'rows',
    worktrees,
    ...(gitMainPath && gitMainPath !== worktrees[0]?.path ? { gitMainPath } : {})
  }
}

/** Keep an existing main checkout's tab and PTY keys after a case-only rename on macOS. */
export async function preserveRegisteredMainWorktreePath(
  store: WorktreeIdentityStore,
  repo: Repo,
  worktrees: GitWorktreeInfo[],
  checkingMainPath?: (rows: GitWorktreeInfo[]) => void
): Promise<GitWorktreeInfo[]> {
  const verify = createRegisteredMainWorktreeProbe(store, repo, worktrees)
  if (!verify) {
    return worktrees
  }
  checkingMainPath?.(worktrees)
  const alias = await verify()
  if (!alias?.isCurrent()) {
    return worktrees
  }
  const rows = [...worktrees]
  rows[0] = { ...worktrees[0], path: repo.path }
  return rows
}

type MainWorktreeAlias = { repo: Repo; worktreeId: string; isCurrent(): boolean }
export type RegisteredMainWorktreeProbe = (
  signal?: AbortSignal
) => Promise<MainWorktreeAlias | null>

/** The catalog can finish its own scan while boot is waiting for the daemon. */
export function restorableMainWorktreeIds(
  store: Store,
  candidates: (MainWorktreeAlias | null)[]
): Set<string> {
  const ids = new Set<string>()
  for (const alias of candidates) {
    if (!alias?.isCurrent()) {
      continue
    }
    const { repo } = alias
    const known = peekWorktreeCatalog(repo, resolveWorktreeScanRuntime(store, repo).runtimeKey)
    const outcome = known?.observation.outcome
    if (!known?.current || (outcome?.kind === 'rows' && outcome.worktrees[0]?.path === repo.path)) {
      ids.add(alias.worktreeId)
    }
  }
  return ids
}

function isLocalGitCheckout(repo: Repo): boolean {
  return !repo.folderUpgradeGitRootPath && !isFolderRepo(repo) && isRepoOnCatalogHost(repo)
}

/** PTY hydration can register Git's direct matches before waiting on these filesystem reads. */
export function createRegisteredMainWorktreeProbe(
  store: WorktreeIdentityStore,
  repo: Repo,
  worktrees: GitWorktreeInfo[]
): RegisteredMainWorktreeProbe | null {
  const main = worktrees[0]
  if (
    process.platform !== 'darwin' ||
    !main?.isMainWorktree ||
    main.path === repo.path ||
    main.isBare ||
    main.prunable ||
    !isLocalGitCheckout(repo) ||
    main.path.toLowerCase() !== repo.path.toLowerCase() ||
    !store?.peekWorktreeMetaForHost
  ) {
    return null
  }

  // Older registrations can already use Git's spelling. Never switch those or merge two identities.
  const registeredPath = repo.path
  const registeredId = composeWorktreeId(repo.id, registeredPath)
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
    worktrees.some((row) => row !== main && areWorktreePathsEqual(row.path, repo.path))
  ) {
    return null
  }
  return async (signal) => {
    throwIfSignalAborted(signal)
    const same = await withTimeout(
      sameLocalCheckout(registeredPath, main.path),
      LOCAL_WORKTREE_PATH_PROBE_TIMEOUT_MS,
      false
    )
    throwIfSignalAborted(signal)
    if (!same) {
      return null
    }
    return {
      repo,
      worktreeId: registeredId,
      isCurrent() {
        const current = store.getRepoForHost
          ? store.getRepoForHost(repo.id, LOCAL_EXECUTION_HOST_ID)
          : repo
        return (
          current?.path === registeredPath &&
          isLocalGitCheckout(current) &&
          existingInstance() === instanceId
        )
      }
    }
  }
}
