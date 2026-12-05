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
// The base keeps its instance id (its lineage) and its place in the list.
const BASE_ONLY_FIELDS = new Set(['instanceId', 'sortOrder'])
// What desktop discovery backfills onto a listed checkout without metadata (worktree-discovery-metadata).
const BACKFILL_FIELDS = new Set([
  'lastActivityAt',
  'instanceId',
  'hostId',
  'projectId',
  'projectHostSetupId',
  'sortOrder'
])

// Before #57602 WSL and Windows Git spelled one drive checkout differently; each repo is checked once per process.
const checkedByStore = new WeakMap<AdoptStore, Set<string>>()

let defaults: Readonly<Record<string, unknown>> | undefined

/** Fields set away from their write default. */
function savedFields(meta: WorktreeMeta): [string, unknown][] {
  defaults ??= mergeWorktreeMetaForWrite(undefined, {})
  const fresh = defaults
  return Object.entries(meta).filter(
    ([field, value]) => value !== undefined && !isDeepStrictEqual(value, fresh[field])
  )
}

/** Only what discovery writes for a checkout nobody has named, commented on or linked. */
function isBackfillOnly(meta: WorktreeMeta): boolean {
  return savedFields(meta).every(([field]) => BACKFILL_FIELDS.has(field))
}

/** `other`'s saved fields that `base` leaves at their default, or all of them when `otherWins`. */
function mergePatch(
  base: WorktreeMeta,
  other: WorktreeMeta,
  otherWins: boolean
): Partial<WorktreeMeta> {
  const baseSaved = new Set(savedFields(base).map(([field]) => field))
  return Object.fromEntries(
    savedFields(other).filter(
      ([field]) => !BASE_ONLY_FIELDS.has(field) && (otherWins || !baseSaved.has(field))
    )
  )
}

/**
 * Re-key metadata saved under another spelling of a listed Windows drive path (`C:\…` from WSL
 * Git, or `C:/…` for a main checkout now spelled like repo.path) to the listed id, moving its
 * sessions and lineage too. When both entries hold metadata, the one with newer work is the base
 * (a discovery backfill never counts as work) and the other's saved fields fill in. If the listed
 * id has sessions or lineage of its own, nothing moves: it only gains fields it lacks.
 * Different drives never match.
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
    const kept = allMeta[listedId]
    // The moved entry is the base unless the listed one holds newer work of its own.
    const keptWins =
      !!kept &&
      !isBackfillOnly(kept) &&
      (kept.lastActivityAt ?? 0) >= (staleMeta.lastActivityAt ?? 0)
    // Sessions and lineage move with the old entry; a collision with the listed id's own refuses.
    if (
      store.adoptWorktreeIdentity(hostWorktreeTargetForRepo(staleId, repo), listedId, {
        replaceDestinationMeta: true
      })
    ) {
      adopted = true
      const patch = kept ? mergePatch(staleMeta, kept, keptWins) : {}
      if (store.setWorktreeMeta && Object.keys(patch).length > 0) {
        store.setWorktreeMeta(target, patch)
      }
      continue
    }
    // Refused: the listed id has its own sessions or lineage; fill what it lacks, delete nothing.
    const patch = kept ? mergePatch(kept, staleMeta, false) : {}
    if (store.setWorktreeMeta && Object.keys(patch).length > 0) {
      store.setWorktreeMeta(target, patch)
      adopted = true
    }
  }
  checked.add(repo.id)
  return adopted
}
