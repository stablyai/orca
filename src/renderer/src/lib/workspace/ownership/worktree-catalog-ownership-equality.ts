import type { Repo } from '../../../../../shared/repository/repo-types'
import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import type {
  WorktreeOperationOwnerRecord,
  WorktreeOperationRouteState
} from './worktree-operation-route'
import type { WorktreeRuntimeOwnerState } from './worktree-runtime-owner-state'

export type WorktreeOwnershipEntry = WorktreeOperationOwnerRecord & {
  instanceId?: string
}

export type WorktreesOwnershipBuckets = Record<string, readonly WorktreeOwnershipEntry[]>

export type DetectedWorktreesOwnershipBuckets = Record<
  string,
  { worktrees: readonly WorktreeOperationOwnerRecord[] }
>

const REPO_OWNER_FIELDS = ['id', 'connectionId', 'executionHostId'] as const
const WORKTREE_OWNER_FIELDS = ['id', 'repoId', 'hostId', 'runtimeOwnerEnvironmentId'] as const
// Why: owner-state types carry these, but no owner rule reads them; a rule that starts to must
// move the field into the compared list above, or these equality caches go stale.
type UncomparedRepoField = 'path' | 'projectGroupId' | 'kind' | 'folderUpgradeGitRootPath'

type KeysOf<T> = T extends unknown ? keyof T : never
type OwnerStateRepo = NonNullable<
  WorktreeOperationRouteState['repos'] | WorktreeRuntimeOwnerState['repos']
>[number]
type OwnerStateWorktree =
  | WorktreeOperationOwnerRecord
  | NonNullable<WorktreeRuntimeOwnerState['worktreesByRepo']>[string][number]
  | NonNullable<WorktreeRuntimeOwnerState['detectedWorktreesByRepo']>[string]['worktrees'][number]
type Covers<Keys, Covered> = [Exclude<Keys, Covered>] extends [never] ? true : false
// Fails to compile when an owner-state type gains a repo or worktree field this file ignores.
const OWNER_SUB_FIELDS_COMPLETE: [
  Covers<KeysOf<OwnerStateRepo>, (typeof REPO_OWNER_FIELDS)[number] | UncomparedRepoField>,
  Covers<KeysOf<OwnerStateWorktree>, (typeof WORKTREE_OWNER_FIELDS)[number]>
] = [true, true]
void OWNER_SUB_FIELDS_COMPLETE

export type RepoSessionOwnershipEntry = Pick<Repo, (typeof REPO_OWNER_FIELDS)[number]>

function sameWorktreeOwnershipList(
  previous: readonly WorktreeOwnershipEntry[],
  next: readonly WorktreeOwnershipEntry[],
  includeInstanceId: boolean
): boolean {
  if (previous === next) {
    return true
  }
  if (previous.length !== next.length) {
    return false
  }
  for (let i = 0; i < next.length; i += 1) {
    const a = previous[i]
    const b = next[i]
    if (a === b) {
      continue
    }
    if (
      WORKTREE_OWNER_FIELDS.some((field) => a[field] !== b[field]) ||
      (includeInstanceId && a.instanceId !== b.instanceId)
    ) {
      return false
    }
  }
  return true
}

/** True when every repo bucket has the same worktree ids and execution-host ownership (ignoring git/HEAD metadata). */
export function sameWorktreeOwnershipBuckets(
  previous: WorktreesOwnershipBuckets | undefined,
  next: WorktreesOwnershipBuckets | undefined,
  options?: { includeInstanceId?: boolean }
): boolean {
  if (previous === next) {
    return true
  }
  if (!previous || !next) {
    return false
  }
  const includeInstanceId = options?.includeInstanceId === true
  const changes = readRecordChanges(next, previous)
  if (!changes) {
    return true
  }
  if (changes.kind === 'addressed') {
    if (changes.added.length > 0 || changes.deleted.size > 0) {
      return false
    }
    for (const repoId of changes.keys) {
      if (!sameWorktreeOwnershipList(previous[repoId], next[repoId], includeInstanceId)) {
        return false
      }
    }
    return true
  }
  const previousKeys = Object.keys(previous)
  const nextKeys = Object.keys(next)
  if (previousKeys.length !== nextKeys.length) {
    return false
  }
  for (let i = 0; i < nextKeys.length; i += 1) {
    const repoId = nextKeys[i]
    if (!Object.hasOwn(previous, repoId)) {
      return false
    }
    if (!sameWorktreeOwnershipList(previous[repoId], next[repoId], includeInstanceId)) {
      return false
    }
  }
  return true
}

/** True when detected worktree catalogs carry the same worktree ids and execution-host ownership. */
export function sameDetectedWorktreeOwnershipBuckets(
  previous: DetectedWorktreesOwnershipBuckets | undefined,
  next: DetectedWorktreesOwnershipBuckets | undefined
): boolean {
  if (previous === next) {
    return true
  }
  if (!previous || !next) {
    return false
  }
  const changes = readRecordChanges(next, previous)
  if (!changes) {
    return true
  }
  if (changes.kind === 'addressed') {
    if (changes.added.length > 0 || changes.deleted.size > 0) {
      return false
    }
    for (const repoId of changes.keys) {
      const a = previous[repoId]
      const b = next[repoId]
      if (a !== b && !sameWorktreeOwnershipList(a.worktrees, b.worktrees, false)) {
        return false
      }
    }
    return true
  }
  const previousKeys = Object.keys(previous)
  const nextKeys = Object.keys(next)
  if (previousKeys.length !== nextKeys.length) {
    return false
  }
  for (let i = 0; i < nextKeys.length; i += 1) {
    const repoId = nextKeys[i]
    if (!Object.hasOwn(previous, repoId)) {
      return false
    }
    const a = previous[repoId]
    const b = next[repoId]
    if (a !== b && !sameWorktreeOwnershipList(a.worktrees, b.worktrees, false)) {
      return false
    }
  }
  return true
}

/** True when repo list carries the same ids and host/SSH ownership relevant to session persistence. */
export function sameRepoSessionOwnership(
  previous: readonly RepoSessionOwnershipEntry[],
  next: readonly RepoSessionOwnershipEntry[]
): boolean {
  if (previous === next) {
    return true
  }
  if (previous.length !== next.length) {
    return false
  }
  for (let i = 0; i < next.length; i += 1) {
    const a = previous[i]
    const b = next[i]
    if (a === b) {
      continue
    }
    if (REPO_OWNER_FIELDS.some((field) => a[field] !== b[field])) {
      return false
    }
  }
  return true
}

/** Stable identity projection over worktreesByRepo: metadata/HEAD refreshes reuse the prior identity. */
export function createWorktreesSessionOwnershipProjection<T extends WorktreesOwnershipBuckets>(): (
  source: T
) => T {
  let lastSource: T | undefined
  let projected: T | undefined
  return (next) => {
    if (lastSource === undefined) {
      lastSource = next
      projected = next
      return next
    }
    if (lastSource !== next) {
      if (!sameWorktreeOwnershipBuckets(lastSource, next)) {
        projected = next
      }
      lastSource = next
    }
    return projected ?? next
  }
}

/** Stable identity projection over repos: metadata-only repo updates reuse the prior identity. */
export function createReposSessionOwnershipProjection<
  T extends readonly RepoSessionOwnershipEntry[]
>(): (source: T) => T {
  let lastSource: T | undefined
  let projected: T | undefined
  return (next) => {
    if (lastSource === undefined) {
      lastSource = next
      projected = next
      return next
    }
    if (lastSource !== next) {
      if (!sameRepoSessionOwnership(lastSource, next)) {
        projected = next
      }
      lastSource = next
    }
    return projected ?? next
  }
}
