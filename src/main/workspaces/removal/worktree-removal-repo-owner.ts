import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { Repo } from '../../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'

export type WorktreeRemovalRepoSource = {
  getRepos: () => readonly Repo[]
  getRepo: (repoId: string) => Repo | undefined
}

export type WorktreeRemovalRepoOwner =
  | { kind: 'resolved'; repo: Repo; ownerCount: number }
  | { kind: 'ambiguous'; owners: readonly Repo[] }
  | { kind: 'missing' }

export function selectWorktreeRemovalOwner(
  owners: readonly Repo[],
  hostId?: ExecutionHostId
): WorktreeRemovalRepoOwner {
  const matches = hostId ? owners.filter((repo) => getRepoExecutionHostId(repo) === hostId) : owners
  if (matches.length === 1 && matches[0]) {
    return { kind: 'resolved', repo: matches[0], ownerCount: owners.length }
  }
  return matches.length > 1 ? { kind: 'ambiguous', owners: matches } : { kind: 'missing' }
}

/** Legacy callers may omit hostId only when the repo has one unambiguous owner. */
export function resolveWorktreeRemovalRepoOwner(
  store: WorktreeRemovalRepoSource,
  repoId: string,
  hostId?: ExecutionHostId
): WorktreeRemovalRepoOwner {
  const repoOwners = store.getRepos().filter((repo) => repo.id === repoId)
  const selected = selectWorktreeRemovalOwner(repoOwners, hostId)
  if (selected.kind !== 'missing') {
    return selected
  }
  const legacyMatch = store.getRepo(repoId)
  return legacyMatch && (!hostId || getRepoExecutionHostId(legacyMatch) === hostId)
    ? { kind: 'resolved', repo: legacyMatch, ownerCount: Math.max(repoOwners.length, 1) }
    : { kind: 'missing' }
}

export function assertWorktreeRemovalProjectStillOrphaned(
  store: WorktreeRemovalRepoSource,
  repoId: string,
  hostId?: ExecutionHostId
): void {
  if (resolveWorktreeRemovalRepoOwner(store, repoId, hostId).kind !== 'missing') {
    throw new Error(
      `Project ${repoId} is tracked again; refresh projects before removing this workspace.`
    )
  }
}

/** Conservatively preserve process state for any other host's repo copy, even if no same-ID worktree is known. */
export function hasWorktreeRemovalRepoOwnerOnOtherHost(
  store: Pick<WorktreeRemovalRepoSource, 'getRepos'>,
  repoId: string,
  hostId: ExecutionHostId
): boolean {
  return store
    .getRepos()
    .some((repo) => repo.id === repoId && getRepoExecutionHostId(repo) !== hostId)
}

export function resolveWorktreeRemovalMetadata(
  store: Pick<WorktreeRemovalRepoSource, 'getRepos'> & {
    getWorktreeMeta: (worktreeId: string) => WorktreeMeta | undefined
    getWorktreeMetaForHost?: (
      worktreeId: string,
      executionHostId: ExecutionHostId
    ) => WorktreeMeta | undefined
  },
  repoId: string,
  worktreeId: string,
  hostId: ExecutionHostId,
  knownOwnerCount?: number
): WorktreeMeta | undefined {
  if (store.getWorktreeMetaForHost) {
    return store.getWorktreeMetaForHost(worktreeId, hostId)
  }
  const meta = store.getWorktreeMeta(worktreeId)
  if (!meta) {
    return undefined
  }
  const repoOwnerCount =
    knownOwnerCount ?? store.getRepos().filter((repo) => repo.id === repoId).length
  if (repoOwnerCount <= 1) {
    return meta
  }
  return meta.hostId === hostId ? meta : undefined
}
