import type { Repo } from '../../../../../shared/repository/repo-types'
import type { WorktreeOperationOwnerRecord } from './worktree-operation-route'

export type WorktreeOwnershipEntry = WorktreeOperationOwnerRecord & {
  instanceId?: string
}

export type WorktreesOwnershipBuckets = Record<string, readonly WorktreeOwnershipEntry[]>

export type DetectedWorktreesOwnershipBuckets = Record<
  string,
  { worktrees: readonly WorktreeOperationOwnerRecord[] }
>

export type RepoSessionOwnershipEntry = Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>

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
      a.id !== b.id ||
      a.repoId !== b.repoId ||
      a.hostId !== b.hostId ||
      a.runtimeOwnerEnvironmentId !== b.runtimeOwnerEnvironmentId ||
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
  const previousKeys = Object.keys(previous)
  const nextKeys = Object.keys(next)
  if (previousKeys.length !== nextKeys.length) {
    return false
  }
  const includeInstanceId = options?.includeInstanceId === true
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
    if (
      a.id !== b.id ||
      a.connectionId !== b.connectionId ||
      a.executionHostId !== b.executionHostId
    ) {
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
