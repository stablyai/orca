import type { PRCheckDetail } from '#shared/github/checks/check-types'
import type { GitHubRepositoryIdentity } from '#shared/github/repositories/repository-identity'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import type { HostedReviewInfo } from '#shared/source-control/hosted-review/hosted-review-contracts'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { AppState } from '@/store/types'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { hasUniqueIndexedRepositoryHost } from '@/lib/workspace/ownership/repository-owner-index'
import { reviewRepositoryOf } from '@/lib/source-control/review/review-owner'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { getWorktreeGitIdentityDisplay } from '#shared/worktree/row-display/git-identity-display'
import { compareWorktreeDisplayName } from '#shared/worktree/display-name-order'
import { getParentPrChecksRefreshIdentity } from './parent-pr-checks-rows'
import type { ParentPrChecksRefreshOutcome, ParentPrChecksRow } from './parent-pr-checks-row-types'

type FetchHostedReview = (
  repoPath: string,
  branch: string,
  options: {
    force?: boolean
    repoId?: string
    repoOwnerExecutionHostId?: string
    staleWhileRevalidate?: boolean
    linkedGitHubPR?: number | null
    linkedGitLabMR?: number | null
    linkedBitbucketPR?: number | null
    linkedAzureDevOpsPR?: number | null
    linkedGiteaPR?: number | null
    currentHeadOid?: string | null
  }
) => Promise<HostedReviewInfo | null>

type FetchPRChecks = (
  repoPath: string,
  prNumber: number,
  branch?: string,
  headSha?: string,
  prRepo?: GitHubRepositoryIdentity | null,
  options?: { repoId?: string; repoOwnerExecutionHostId?: string; force?: boolean }
) => Promise<PRCheckDetail[]>

type ReviewFetchOwner = { repoId: string; repoOwnerExecutionHostId?: string }

/** Pins a read to the row's host. Left out when that host has several rows for the id, since reads then reject it. */
export function reviewFetchOwner(repos: readonly Repo[], repo: Repo): ReviewFetchOwner {
  const hostId = getRepoExecutionHostId(repo)
  return hasUniqueIndexedRepositoryHost(repos, repo.id, hostId)
    ? { repoId: repo.id, repoOwnerExecutionHostId: hostId }
    : { repoId: repo.id }
}

type ParentPrChecksRefreshCandidate = {
  identity: string
  worktree: Worktree
  repo: Repo
  fetchOwner: ReviewFetchOwner
  branch: string
  linkedReview: boolean
  knownReview: boolean
}

type RunLimitedParentPrChecksRefreshesArgs = {
  candidates: readonly ParentPrChecksRefreshCandidate[]
  concurrency?: number
  force?: boolean
  fetchHostedReviewForBranch: FetchHostedReview
  fetchPRChecks?: FetchPRChecks
  onOutcome?: (identity: string, outcome: ParentPrChecksRefreshOutcome) => void
}

type ParentPrChecksHeadRead = {
  contextKey: string
  repo: Repo
  branch: string
  reviewNumber: number
  headSha: string
  githubRepository: GitHubRepositoryIdentity | null
}

const MAX_CONCURRENT_REFRESHES = 3

export function getParentPrChecksRefreshCandidates({
  worktrees,
  repos,
  knownReviewIdentities = new Set()
}: {
  worktrees: readonly Worktree[]
  repos: AppState['repos']
  knownReviewIdentities?: ReadonlySet<string>
}): ParentPrChecksRefreshCandidate[] {
  const repoMap = getIndexedRepoMap(repos)
  return worktrees
    .map((worktree) => {
      const repo = reviewRepositoryOf(repoMap, worktree)
      const branch = getBranchName(worktree)
      if (!repo || isFolderRepo(repo) || worktree.isBare || !branch) {
        return null
      }
      const identity = getParentPrChecksRefreshIdentity(worktree, repo, branch)
      return {
        identity,
        worktree,
        repo,
        fetchOwner: reviewFetchOwner(repos, repo),
        branch,
        linkedReview: hasLinkedReview(worktree),
        knownReview: knownReviewIdentities.has(identity)
      }
    })
    .filter((candidate): candidate is ParentPrChecksRefreshCandidate => candidate !== null)
    .sort(compareRefreshCandidates)
}

export async function runLimitedParentPrChecksRefreshes({
  candidates,
  concurrency = MAX_CONCURRENT_REFRESHES,
  force = false,
  fetchHostedReviewForBranch,
  fetchPRChecks,
  onOutcome
}: RunLimitedParentPrChecksRefreshesArgs): Promise<Map<string, ParentPrChecksRefreshOutcome>> {
  const outcomes = new Map<string, ParentPrChecksRefreshOutcome>()
  const queue = [...candidates].sort(compareRefreshCandidates)
  const workerCount = Math.max(1, Math.min(concurrency, queue.length || 1))
  let cursor = 0

  const runWorker = async (): Promise<void> => {
    while (cursor < queue.length) {
      const candidate = queue[cursor]
      cursor += 1
      outcomes.set(candidate.identity, { kind: 'loading' })
      onOutcome?.(candidate.identity, { kind: 'loading' })
      const outcome = await refreshParentPrChecksCandidate(
        candidate,
        fetchHostedReviewForBranch,
        fetchPRChecks,
        force
      )
      outcomes.set(candidate.identity, outcome)
      onOutcome?.(candidate.identity, outcome)
    }
  }

  await Promise.all(Array.from({ length: workerCount }, runWorker))
  return outcomes
}

/** Rows whose review moved, after their refresh, to a head whose checks that refresh did not read. */
export function getParentPrChecksHeadReads(
  rows: readonly ParentPrChecksRow[],
  refreshOutcomes: ReadonlyMap<string, ParentPrChecksRefreshOutcome>
): ParentPrChecksHeadRead[] {
  return rows.flatMap((row) => {
    const { repo, branch, reviewNumber, headSha } = row
    if (row.checksRead || row.provider !== 'github' || !repo || !branch) {
      return []
    }
    if (reviewNumber === null || !headSha) {
      return []
    }
    const outcome = refreshOutcomes.get(
      getParentPrChecksRefreshIdentity(row.worktree, repo, branch)
    )
    if (outcome?.kind !== 'found' || outcome.review.headSha === headSha) {
      return []
    }
    return [
      {
        contextKey: row.checkDetailsContextKey,
        repo,
        branch,
        reviewNumber,
        headSha,
        githubRepository: row.githubRepository ?? null
      }
    ]
  })
}

/** Reads each head once: a failed read leaves the cache empty, so the row alone cannot tell it was tried. */
export function createParentPrChecksHeadReader({
  fetchPRChecks,
  onReadingChange
}: {
  fetchPRChecks: FetchPRChecks
  onReadingChange: (contextKey: string, isReading: boolean) => void
}): (reads: readonly ParentPrChecksHeadRead[], repos: readonly Repo[]) => void {
  const requestedKeys = new Set<string>()
  const queue: (ParentPrChecksHeadRead & { fetchOwner: ReviewFetchOwner })[] = []
  let activeWorkers = 0

  const runWorker = async (): Promise<void> => {
    activeWorkers += 1
    for (let read = queue.shift(); read; read = queue.shift()) {
      try {
        await fetchPRChecks(
          read.repo.path,
          read.reviewNumber,
          read.branch,
          read.headSha,
          read.githubRepository,
          read.fetchOwner
        )
      } catch (error) {
        console.error('Failed to read checks for the refreshed review:', error)
      }
      onReadingChange(read.contextKey, false)
    }
    activeWorkers -= 1
  }

  return (reads, repos) => {
    for (const read of reads) {
      if (requestedKeys.has(read.contextKey)) {
        continue
      }
      requestedKeys.add(read.contextKey)
      onReadingChange(read.contextKey, true)
      queue.push({ ...read, fetchOwner: reviewFetchOwner(repos, read.repo) })
      if (activeWorkers < MAX_CONCURRENT_REFRESHES) {
        void runWorker()
      }
    }
  }
}

async function refreshParentPrChecksCandidate(
  candidate: ParentPrChecksRefreshCandidate,
  fetchHostedReviewForBranch: FetchHostedReview,
  fetchPRChecks: FetchPRChecks | undefined,
  force: boolean
): Promise<ParentPrChecksRefreshOutcome> {
  try {
    const review = await fetchHostedReviewForBranch(candidate.repo.path, candidate.branch, {
      force,
      ...candidate.fetchOwner,
      linkedGitHubPR: candidate.worktree.linkedPR ?? null,
      linkedGitLabMR: candidate.worktree.linkedGitLabMR ?? null,
      linkedBitbucketPR: candidate.worktree.linkedBitbucketPR ?? null,
      linkedAzureDevOpsPR: candidate.worktree.linkedAzureDevOpsPR ?? null,
      linkedGiteaPR: candidate.worktree.linkedGiteaPR ?? null,
      currentHeadOid: candidate.worktree.head ?? null,
      staleWhileRevalidate: true
    })
    if (!review) {
      // This API conflates misses and provider errors as null; keep it neutral rather than claiming absence or failure.
      return { kind: 'unavailable' }
    }
    if (review.provider === 'github') {
      await fetchPRChecks?.(
        candidate.repo.path,
        review.number,
        candidate.branch,
        review.headSha,
        review.githubRepository ?? null,
        { ...candidate.fetchOwner, force }
      )
    }
    return { kind: 'found', review }
  } catch (error) {
    return { kind: 'error', error }
  }
}

function compareRefreshCandidates(
  left: ParentPrChecksRefreshCandidate,
  right: ParentPrChecksRefreshCandidate
): number {
  const leftPriority = getRefreshPriority(left)
  const rightPriority = getRefreshPriority(right)
  return (
    leftPriority - rightPriority ||
    (right.worktree.lastActivityAt ?? 0) - (left.worktree.lastActivityAt ?? 0) ||
    compareWorktreeDisplayName(left.worktree, right.worktree)
  )
}

function getRefreshPriority(candidate: ParentPrChecksRefreshCandidate): number {
  if (candidate.linkedReview) {
    return 0
  }
  if (candidate.knownReview) {
    return 1
  }
  return 2
}

function getBranchName(worktree: Worktree): string | null {
  const identity = getWorktreeGitIdentityDisplay(worktree)
  return identity?.kind === 'branch' ? identity.branchName : null
}

function hasLinkedReview(worktree: Worktree): boolean {
  return Boolean(
    worktree.linkedPR ??
    worktree.linkedGitLabMR ??
    worktree.linkedBitbucketPR ??
    worktree.linkedAzureDevOpsPR ??
    worktree.linkedGiteaPR ??
    null
  )
}
