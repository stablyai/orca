import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { hostedReviewInfoFromGitHubPRInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-github'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'
import { isGitHubPRSuppressed } from '../../../../../../shared/worktree/hosted-review/github-pr-suppression'
import { getWorktreeCardPrDisplay } from '@/components/sidebar/workspace-card/review/worktree-card-pr-display'
import { linkedReviewHintKey } from '@/store/slices/hosted-review/hosted-review-cache-identity'
import {
  getBranchName,
  getCheckDetailNames,
  getCheckDetails,
  getHostedReviewKey,
  getReviewLabel
} from './parent-pr-checks-rows-helpers'
import { isStaleMergedGitHubReviewForHead } from '@/store/slices/hosted-review/hosted-review-cache-state'
import {
  PARENT_PR_CHECKS_GROUP_LABELS,
  PARENT_PR_CHECKS_GROUP_ORDER,
  type BuildParentPrChecksRowsArgs,
  type ParentPrChecksProjection,
  type ParentPrChecksRefreshOutcome,
  type ParentPrChecksRow,
  type ParentPrChecksSummary
} from './parent-pr-checks-row-types'
import {
  classifyParentPrChecksRowStatus,
  getRowCheckTone,
  getRowSummary,
  groupForRowStatus
} from './parent-pr-checks-row-status'
import {
  canUseParentPrChecksGitHubPRCacheEntry,
  getParentPrChecksGitHubPRCacheEntry
} from './parent-pr-checks-github-pr-cache'
import { canUseParentPrChecksHostedReviewCacheEntry } from './parent-pr-checks-hosted-review-cache'

type ParentPrChecksRowSourceArgs = Omit<BuildParentPrChecksRowsArgs, 'repos'>

export function buildParentPrChecksProjection(
  args: BuildParentPrChecksRowsArgs
): ParentPrChecksProjection {
  const repoById = new Map(args.repos.map((repo) => [repo.id, repo]))
  const rows = buildParentPrChecksRows({ ...args, repoById })
  const groups = PARENT_PR_CHECKS_GROUP_ORDER.map((key) => ({
    key,
    label: PARENT_PR_CHECKS_GROUP_LABELS[key],
    rows: rows.filter((row) => row.group === key)
  })).filter((group) => group.rows.length > 0)
  return { rows, groups, summary: summarizeParentPrChecksRows(rows) }
}

export function buildParentPrChecksRows(
  args: ParentPrChecksRowSourceArgs & { repoById: ReadonlyMap<string, Repo> }
): ParentPrChecksRow[] {
  return args.worktrees.map((worktree) =>
    buildParentPrChecksRow({
      ...args,
      worktree,
      repo: args.repoById.get(worktree.repoId) ?? null
    })
  )
}

export function summarizeParentPrChecksRows(
  rows: readonly ParentPrChecksRow[]
): ParentPrChecksSummary {
  return {
    attached: rows.length,
    knownReview: rows.filter((row) => row.reviewLabel !== null && row.status !== 'noReview').length,
    failing: rows.filter((row) => row.group === 'needsAttention').length,
    pending: rows.filter((row) => row.group === 'pending').length,
    passing: rows.filter((row) => row.group === 'passing').length,
    noPr: rows.filter((row) => row.status === 'noReview').length,
    unknown: rows.filter((row) =>
      [
        'notFetched',
        'loading',
        'linkedDetailsUnavailable',
        'refreshError',
        'unsupported',
        'unavailable'
      ].includes(row.status)
    ).length
  }
}

export function getParentPrChecksRefreshIdentity(
  worktree: Worktree,
  repo: Repo | null,
  branch: string | null
): string {
  return [
    worktree.id,
    worktree.instanceId ?? '',
    repo?.id ?? worktree.repoId,
    branch ?? '',
    linkedReviewHintKey(getLinkedReviewHints(worktree))
  ].join('::')
}

function buildParentPrChecksRow(
  args: ParentPrChecksRowSourceArgs & { worktree: Worktree; repo: Repo | null }
): ParentPrChecksRow {
  const branch = getBranchName(args.worktree)
  const refreshIdentity = getParentPrChecksRefreshIdentity(args.worktree, args.repo, branch)
  const outcome = args.refreshOutcomes?.get(refreshIdentity)
  const reviewSnapshot = getReviewSnapshot(args, branch, outcome)
  const fallbackDisplay = getWorktreeCardPrDisplay(
    reviewSnapshot.review,
    args.worktree.linkedPR,
    args.worktree.linkedGitLabMR ?? null,
    args.worktree.linkedBitbucketPR ?? null,
    args.worktree.linkedAzureDevOpsPR ?? null,
    args.worktree.linkedGiteaPR ?? null,
    args.worktree.linkedAtomGitPR ?? null,
    { suppressedGitHubPR: args.worktree.suppressedGitHubPR ?? null }
  )
  const review = reviewSnapshot.review
  const status = classifyParentPrChecksRowStatus({
    isUnavailable: !args.repo || isFolderRepo(args.repo) || args.worktree.isBare || !branch,
    review,
    hasCacheEntry: reviewSnapshot.hasCacheEntry,
    outcome,
    hasFallbackReview: fallbackDisplay !== null
  })
  const checkDetails = getCheckDetails(args, review, branch)
  const detailNames = getCheckDetailNames(checkDetails, status)

  return {
    id: args.worktree.id,
    refreshIdentity,
    worktree: args.worktree,
    repo: args.repo,
    branch,
    status,
    group: groupForRowStatus(status),
    checkTone: getRowCheckTone(status, review),
    checksSummary: review?.checksSummary,
    title: review?.title ?? fallbackDisplay?.title ?? branch ?? args.worktree.displayName,
    reviewNumber: review?.number ?? fallbackDisplay?.number ?? null,
    reviewLabel: getReviewLabel(review, fallbackDisplay),
    reviewUrl: review?.url ?? fallbackDisplay?.url ?? null,
    reviewState: review?.state ?? fallbackDisplay?.state ?? null,
    reviewStatus: review?.status ?? fallbackDisplay?.status ?? null,
    provider: review?.provider ?? fallbackDisplay?.provider ?? null,
    githubRepository: review?.provider === 'github' ? (review.githubRepository ?? null) : null,
    summary: getRowSummary(status, review, detailNames),
    detailNames,
    checks: checkDetails,
    isRefreshing: outcome?.kind === 'loading',
    hasLinkedReview: hasLinkedReview(args.worktree)
  }
}

function getReviewSnapshot(
  args: ParentPrChecksRowSourceArgs & { worktree: Worktree; repo: Repo | null },
  branch: string | null,
  outcome: ParentPrChecksRefreshOutcome | undefined
): { review: HostedReviewInfo | null | undefined; hasCacheEntry: boolean } {
  if (
    outcome?.kind === 'found' &&
    !isStaleMergedGitHubReviewForHead({ data: outcome.review }, args.worktree.head) &&
    (outcome.review.provider !== 'github' ||
      !isGitHubPRSuppressed(args.worktree, outcome.review.number))
  ) {
    return { review: outcome.review, hasCacheEntry: true }
  }
  if (!args.repo || !branch) {
    return { review: undefined, hasCacheEntry: false }
  }
  const scopedArgs = { ...args, repo: args.repo }
  const hostedReviewEntry = args.hostedReviewCache[getHostedReviewKey(scopedArgs, branch)]
  if (
    hostedReviewEntry?.data &&
    canUseParentPrChecksHostedReviewCacheEntry(
      args.worktree,
      hostedReviewEntry.data,
      hostedReviewEntry
    )
  ) {
    return { review: hostedReviewEntry.data, hasCacheEntry: true }
  }
  const prEntry = getParentPrChecksGitHubPRCacheEntry({
    prCache: args.prCache,
    repo: args.repo,
    branch,
    settings: args.settings
  })
  if (canUseParentPrChecksGitHubPRCacheEntry(args.worktree, prEntry, hostedReviewEntry)) {
    return {
      review: hostedReviewInfoFromGitHubPRInfo(prEntry.data),
      hasCacheEntry: true
    }
  }
  return {
    review: hostedReviewEntry?.data === null ? null : undefined,
    hasCacheEntry: hostedReviewEntry !== undefined
  }
}

function hasLinkedReview(worktree: Worktree): boolean {
  return Boolean(
    worktree.linkedPR ??
    worktree.linkedGitLabMR ??
    worktree.linkedBitbucketPR ??
    worktree.linkedAzureDevOpsPR ??
    worktree.linkedGiteaPR ??
    worktree.linkedAtomGitPR ??
    worktree.linkedAtomGitPR ??
    null
  )
}

function getLinkedReviewHints(worktree: Worktree): Parameters<typeof linkedReviewHintKey>[0] {
  return {
    linkedGitHubPR: worktree.linkedPR ?? null,
    linkedGitLabMR: worktree.linkedGitLabMR ?? null,
    linkedBitbucketPR: worktree.linkedBitbucketPR ?? null,
    linkedAzureDevOpsPR: worktree.linkedAzureDevOpsPR ?? null,
    linkedGiteaPR: worktree.linkedGiteaPR ?? null,
    linkedAtomGitPR: worktree.linkedAtomGitPR ?? null
  }
}
