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
import { derivePRCheckStatus } from '#shared/source-control/checks/pr-check-status'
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
  options?: {
    repoId?: string
    repoOwnerExecutionHostId?: string
    force?: boolean
    noCache?: boolean
  }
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

type ChangedReviewChecksRead = {
  contextKey: string
  repo: Repo
  branch: string
  reviewNumber: number
  headSha: string
  githubRepository: GitHubRepositoryIdentity | null
  fetchOwner: ReviewFetchOwner
  noCache: boolean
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

/** Reads checks again when a review moves to a new head or changes status after its refresh; a failed read is not retried. */
export function createChangedReviewChecksReader({
  fetchPRChecks,
  onReadingChange
}: {
  fetchPRChecks: FetchPRChecks
  onReadingChange: (contextKey: string, isReading: boolean) => void
}): (
  rows: readonly ParentPrChecksRow[],
  refreshOutcomes: ReadonlyMap<string, ParentPrChecksRefreshOutcome>,
  repos: readonly Repo[]
) => void {
  const lastSeen = new Map<
    string,
    Pick<ParentPrChecksRow, 'reviewStatus' | 'checks'> & { outcome: ParentPrChecksRefreshOutcome }
  >()
  const queued = new Map<string, ChangedReviewChecksRead>()
  const active = new Set<string>()

  const runRead = async (read: ChangedReviewChecksRead): Promise<void> => {
    try {
      await fetchPRChecks(
        read.repo.path,
        read.reviewNumber,
        read.branch,
        read.headSha,
        read.githubRepository,
        { ...read.fetchOwner, noCache: read.noCache }
      )
    } catch (error) {
      console.error('Failed to read checks for the changed review:', error)
    }
    active.delete(read.contextKey)
    if (!queued.has(read.contextKey)) {
      onReadingChange(read.contextKey, false)
    }
    startQueuedReads()
  }

  const startQueuedReads = (): void => {
    for (const [contextKey, read] of queued) {
      if (active.size >= MAX_CONCURRENT_REFRESHES) {
        return
      }
      // The store would answer an overlapping read of this head with the older one.
      if (!active.has(contextKey)) {
        queued.delete(contextKey)
        active.add(contextKey)
        void runRead(read)
      }
    }
  }

  return (rows, refreshOutcomes, repos) => {
    for (const row of rows) {
      const { repo, branch, reviewNumber, headSha, checkDetailsContextKey: contextKey } = row
      if (row.provider !== 'github' || !repo || !branch || reviewNumber === null || !headSha) {
        continue
      }
      const outcome = refreshOutcomes.get(
        getParentPrChecksRefreshIdentity(row.worktree, repo, branch)
      )
      if (outcome?.kind !== 'found') {
        continue
      }
      const { reviewStatus, checks } = row
      const previous = lastSeen.get(contextKey)
      lastSeen.set(contextKey, { outcome, reviewStatus, checks })

      const isNewHead = outcome.review.headSha !== headSha
      const isNewOutcome = previous?.outcome !== outcome
      const isFirstRead = isNewHead && !row.checksRead && isNewOutcome
      const refreshed = isNewHead ? row : { reviewStatus: outcome.review.status, checks: null }
      const known = previous && (isNewHead || !isNewOutcome) ? previous : refreshed
      // A checks read also writes the status it derived; the new list already explains that change.
      const statusChanged =
        known.reviewStatus !== reviewStatus &&
        (known.checks === checks || derivePRCheckStatus(checks) !== reviewStatus)
      if (!isFirstRead && !statusChanged) {
        continue
      }
      queued.set(contextKey, {
        contextKey,
        repo,
        branch,
        reviewNumber,
        headSha,
        githubRepository: row.githubRepository ?? null,
        fetchOwner: reviewFetchOwner(repos, repo),
        noCache: !isFirstRead
      })
      onReadingChange(contextKey, true)
    }
    startQueuedReads()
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
