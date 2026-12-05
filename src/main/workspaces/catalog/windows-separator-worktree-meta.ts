import { isDeepStrictEqual } from 'node:util'
import type { Repo } from '../../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import { mergeWorktreeMetaForWrite } from '../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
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
  setWorktreeMeta?: Store['setWorktreeMeta']
}

const WINDOWS_DRIVE_PATH = /^[A-Za-z]:[\\/]/
// Ownership and ordering stay with the listed entry; only descriptive fields fill in.
const IDENTITY_FIELDS = new Set([
  'instanceId',
  'hostId',
  'projectId',
  'projectHostSetupId',
  'sortOrder'
])

// Before #57602 WSL and Windows Git spelled one drive checkout differently; each repo is checked once per process.
const checkedByStore = new WeakMap<AdoptStore, Set<string>>()

let defaults: Readonly<Record<string, unknown>> | undefined

/** Descriptive fields the kept entry has at their default while the old entry set them. */
function fieldsKeptLacks(kept: WorktreeMeta, old: WorktreeMeta): Partial<WorktreeMeta> {
  defaults ??= mergeWorktreeMetaForWrite(undefined, {})
  const fresh = defaults
  const keptFields: Readonly<Record<string, unknown>> = kept
  return Object.fromEntries(
    Object.entries(old).filter(
      ([field, value]) =>
        !IDENTITY_FIELDS.has(field) &&
        value !== undefined &&
        !isDeepStrictEqual(value, fresh[field]) &&
        (keptFields[field] === undefined || isDeepStrictEqual(keptFields[field], fresh[field]))
    )
  )
}

/**
 * Re-key metadata saved under another spelling of a listed Windows drive path (`C:\…` from WSL
 * Git, or `C:/…` for a main checkout now spelled like repo.path) to the listed id. A listed id
 * holding only a scan stamp takes the whole entry; one with saved state keeps it and only fills
 * fields it lacks, so nothing is deleted without being moved. Different drives never match.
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
  const allMeta = readAllWorktreeMetaForRepo(store, repo)
  let adopted = false
  for (const [staleId, staleMeta] of Object.entries(allMeta)) {
    const path = splitWorktreeId(staleId)?.worktreePath ?? ''
    const key = WINDOWS_DRIVE_PATH.test(path)
      ? worktreeRetentionIdComparisonKey(staleId, 'win32')
      : null
    const listedId = key ? listedByKey.get(key) : null
    if (!listedId || listedId === staleId) {
      continue
    }
    const target = hostWorktreeTargetForRepo(listedId, repo)
    if (store.adoptWorktreeIdentity(hostWorktreeTargetForRepo(staleId, repo), listedId)) {
      adopted = true
      continue
    }
    const kept = allMeta[listedId]
    const missing = kept ? fieldsKeptLacks(kept, staleMeta) : {}
    if (kept && store.setWorktreeMeta && Object.keys(missing).length > 0) {
      store.setWorktreeMeta(target, missing)
      adopted = true
    }
  }
  checked.add(repo.id)
  return adopted
}
