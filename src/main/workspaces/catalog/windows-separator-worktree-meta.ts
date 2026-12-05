import type { Repo } from '../../../shared/repository/repo-types'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import { composeWorktreeId, splitWorktreeId } from '../../../shared/worktree/id'
import {
  hostWorktreeTargetForRepo,
  readAllWorktreeMetaForRepo,
  type HostQualifiedWorktreeMetaStore
} from '../../persistence/host-qualified-worktree-meta'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import type { Store } from '../../persistence/loading-store/store'
import { worktreeRetentionIdComparisonKey } from './worktree-retention-path-comparison'

type AdoptStore = HostQualifiedWorktreeMetaStore & {
  adoptWorktreeIdentity?: Store['adoptWorktreeIdentity']
}

const BACKSLASH_DRIVE_PATH = /^[A-Za-z]:\\/

// Backslash drive ids came only from WSL Git listings before #57602; each repo is checked once per process.
const checkedByStore = new WeakMap<AdoptStore, Set<string>>()

/**
 * Re-key metadata a WSL Git listing saved under `repo::C:\…` to the `repo::C:/…` id every listing
 * now uses. When the listed id already holds saved state it wins, and the old entry stays as it
 * is: adoption never writes over saved state. Different drives or folders never match.
 */
export function adoptWindowsSeparatorWorktreeMeta(
  store: AdoptStore,
  repo: Repo,
  gitWorktrees: readonly Pick<GitWorktreeInfo, 'path'>[]
): boolean {
  if (
    !store.adoptWorktreeIdentity ||
    isFolderRepo(repo) ||
    getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID
  ) {
    return false
  }
  let checked = checkedByStore.get(store)
  if (!checked) {
    checked = new Set()
    checkedByStore.set(store, checked)
  }
  if (checked.has(repo.id)) {
    return false
  }
  // Comparison key -> the one listed id; null when Git lists two spellings of one path.
  const listedByKey = new Map<string, string | null>()
  for (const { path } of gitWorktrees) {
    const id = composeWorktreeId(repo.id, path)
    const key = worktreeRetentionIdComparisonKey(id, 'win32')
    if (key) {
      listedByKey.set(key, listedByKey.has(key) ? null : id)
    }
  }
  // The main checkout's id is spelled from repo.path, which callers read directly; never move it.
  const repoPathId = composeWorktreeId(repo.id, repo.path)
  let adopted = false
  for (const staleId of Object.keys(readAllWorktreeMetaForRepo(store, repo))) {
    const path = splitWorktreeId(staleId)?.worktreePath ?? ''
    const key = BACKSLASH_DRIVE_PATH.test(path)
      ? worktreeRetentionIdComparisonKey(staleId, 'win32')
      : null
    const listedId = key ? listedByKey.get(key) : null
    if (!listedId || listedId === staleId || staleId === repoPathId) {
      continue
    }
    if (store.adoptWorktreeIdentity(hostWorktreeTargetForRepo(staleId, repo), listedId)) {
      adopted = true
    }
  }
  checked.add(repo.id)
  return adopted
}
