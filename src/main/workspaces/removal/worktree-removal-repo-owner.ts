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

export type ResolvedWorktreeRemovalOwner = { kind: 'resolved'; repo: Repo; ownerCount: number }

export type WorktreeRemovalRepoOwner =
  | ResolvedWorktreeRemovalOwner
  | { kind: 'ambiguous'; owners: readonly Repo[] }
  | { kind: 'missing' }

/** Legacy callers may omit hostId only when the repo has one unambiguous owner. */
export function resolveWorktreeRemovalRepoOwner(
  store: WorktreeRemovalRepoSource,
  repoId: string,
  hostId?: ExecutionHostId
): WorktreeRemovalRepoOwner {
  const owners = store.getRepos().filter((repo) => repo.id === repoId)
  const owner = selectWorktreeRemovalOwner(owners, hostId)
  if (owner.kind !== 'missing') {
    return owner
  }
  const legacyMatch = store.getRepo(repoId)
  return legacyMatch && (!hostId || getRepoExecutionHostId(legacyMatch) === hostId)
    ? { kind: 'resolved', repo: legacyMatch, ownerCount: owners.length || 1 }
    : { kind: 'missing' }
}

export function selectWorktreeRemovalOwner(
  owners: readonly Repo[],
  hostId?: ExecutionHostId
): WorktreeRemovalRepoOwner {
  const matches = hostId ? owners.filter((repo) => getRepoExecutionHostId(repo) === hostId) : owners
  if (matches.length === 1) {
    return { kind: 'resolved', repo: matches[0], ownerCount: owners.length }
  }
  return matches.length > 1 ? { kind: 'ambiguous', owners } : { kind: 'missing' }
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
  },
  repoId: string,
  worktreeId: string,
  hostId: ExecutionHostId,
  ownerCount?: number
): WorktreeMeta | undefined {
  const meta = store.getWorktreeMeta(worktreeId)
  if (!meta) {
    return undefined
  }
  const repoOwnerCount = ownerCount ?? store.getRepos().filter((repo) => repo.id === repoId).length
  if (repoOwnerCount <= 1) {
    return meta
  }
  return meta.hostId === hostId ? meta : undefined
}
