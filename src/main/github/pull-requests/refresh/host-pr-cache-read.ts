import type { PRSnapshotReply } from '../../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'

/** The worktree fields the backfill reads; ResolvedWorktree rows satisfy it. */
export type HostPRBackfillWorktree = Pick<
  Worktree,
  'id' | 'repoId' | 'hostId' | 'branch' | 'head' | 'linkedPR' | 'isMainWorktree'
> &
  Partial<Pick<Worktree, 'isBare' | 'linkedWorkItem' | 'linkedItems'>>

/** The hosted PR read a backfill target goes through; it answers with the served outcome. */
export type HostPRBackfillRuntime = {
  listHostPRCacheWorktrees(): Promise<{
    worktrees: readonly HostPRBackfillWorktree[]
    repos: readonly Repo[]
  }>
  getRepoPRForBranch(
    repoSelector: string,
    branch: string,
    linkedPRNumber?: number | null,
    fallbackPRNumber?: number | null,
    acceptMergedFallbackPR?: boolean,
    currentHeadOid?: string | null,
    reason?: 'visible',
    userRefresh?: boolean,
    clientKind?: undefined,
    signal?: AbortSignal,
    acceptRevalidationOnly?: boolean,
    selected?: boolean,
    linkedPRUrl?: string
  ): Promise<PRSnapshotReply>
}

// Budgeted background reads share the coordinator's admission, pacing and rate-limit gates.
export function readHostPRForBackfill(
  runtime: HostPRBackfillRuntime,
  repo: Repo,
  branch: string,
  linkedPR: number,
  head: string | null,
  signal?: AbortSignal,
  linkedPRUrl?: string
): Promise<PRSnapshotReply> {
  if (linkedPRUrl) {
    return runtime.getRepoPRForBranch(
      repo.id,
      branch,
      linkedPR,
      null,
      false,
      head,
      'visible',
      undefined,
      undefined,
      signal,
      false,
      false,
      linkedPRUrl
    )
  }
  return runtime.getRepoPRForBranch(
    repo.id,
    branch,
    linkedPR,
    null,
    false,
    head,
    'visible',
    undefined,
    undefined,
    signal
  )
}
