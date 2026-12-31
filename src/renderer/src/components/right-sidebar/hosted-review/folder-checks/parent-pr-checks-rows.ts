import type { PRCheckDetail } from '#shared/github/checks/check-types'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import type { HostedReviewInfo } from '#shared/source-control/hosted-review/hosted-review-contracts'
import { hostedReviewInfoFromGitHubPRInfo } from '#shared/source-control/hosted-review/hosted-review-github'
import { getProviderChecksOutcome } from '#shared/source-control/checks/provider-check-summary'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { getRepoHostIdentity } from '#shared/repository/repo-host-identity'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { reviewRepositoryOf } from '@/lib/source-control/review/review-owner'
import { isGitHubPRSuppressed } from '#shared/worktree/hosted-review/github-pr-suppression'
import { getWorktreeCardPrDisplay } from '@/lib/workspace/references/worktree-card-pr-display'
import { getWorktreeGitIdentityDisplay } from '#shared/worktree/row-display/git-identity-display'
import { getGitHubRepoCacheKey } from '#shared/github/cache/github-cache-key'
import {
  getHostedReviewCacheKey,
  linkedReviewHintKey
} from '@/store/slices/hosted-review/hosted-review-cache-identity'
import { prChecksCacheSuffix } from '@/store/github/cache/cache-identity'
import { checksPanelAsyncResultKey } from '../../checks-panel/refresh/checks-panel-async-result-key'
import {
  type HostedReviewCacheEntry,
  isStaleMergedGitHubReviewForHead
} from '@/store/slices/hosted-review/hosted-review-cache-state'
import {
  PARENT_PR_CHECKS_GROUP_LABELS,
  PARENT_PR_CHECKS_GROUP_ORDER,
  type BuildParentPrChecksRowsArgs,
  type ParentPrChecksCacheEntry,
  type ParentPrChecksProjection,
  type ParentPrChecksRefreshOutcome,
  type ParentPrChecksRow,
  type ParentPrChecksRowStatus,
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
  const rows = buildParentPrChecksRows({ ...args, repoMap: getIndexedRepoMap(args.repos) })
  const groups = PARENT_PR_CHECKS_GROUP_ORDER.map((key) => ({
    key,
    label: PARENT_PR_CHECKS_GROUP_LABELS[key],
    rows: rows.filter((row) => row.group === key)
  })).filter((group) => group.rows.length > 0)
  return { rows, groups, summary: summarizeParentPrChecksRows(rows) }
}

export function buildParentPrChecksRows(
  args: ParentPrChecksRowSourceArgs & { repoMap: Map<string, Repo> }
): ParentPrChecksRow[] {
  return args.worktrees.map((worktree) =>
    buildParentPrChecksRow({
      ...args,
      worktree,
      repo: reviewRepositoryOf(args.repoMap, worktree)
    })
  )
}

function summarizeParentPrChecksRows(rows: readonly ParentPrChecksRow[]): ParentPrChecksSummary {
  return {
    attached: rows.length,
    knownReview: rows.filter((row) => row.reviewLabel !== null && row.status !== 'noReview').length,
    failing: rows.filter(
      (row) =>
        row.status === 'failing' ||
        // A conflict hides the check status, but its checks can fail too.
        (row.status === 'conflict' &&
          getProviderChecksOutcome(row.checksSummary, row.reviewStatus ?? 'neutral') === 'failure')
    ).length,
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
    getWorktreeHostIdentity(worktree),
    worktree.instanceId ?? '',
    repo ? getRepoHostIdentity(repo) : worktree.repoId,
    branch ?? '',
    linkedReviewHintKey(getLinkedReviewHints(worktree))
  ].join('::')
}

function buildParentPrChecksRow(
  args: ParentPrChecksRowSourceArgs & { worktree: Worktree; repo: Repo | null }
): ParentPrChecksRow {
  const branch = getBranchName(args.worktree)
  const refreshIdentity = getParentPrChecksRefreshIdentity(args.worktree, args.repo, branch)
  const refresh = args.refreshOutcomes?.get(refreshIdentity)
  const hostedReviewEntry = getHostedReviewEntry(args, branch)
  const outcome: ParentPrChecksRefreshOutcome | undefined =
    refresh?.kind === 'found' &&
    isAuthoritativeReviewMiss(hostedReviewEntry, args.worktree, refresh.review)
      ? { kind: 'no-review' }
      : refresh
  const reviewSnapshot = getReviewSnapshot(args, branch, outcome, hostedReviewEntry)
  const fallbackDisplay = getWorktreeCardPrDisplay(
    reviewSnapshot.review,
    args.worktree.linkedPR,
    args.worktree.linkedGitLabMR ?? null,
    args.worktree.linkedBitbucketPR ?? null,
    args.worktree.linkedAzureDevOpsPR ?? null,
    args.worktree.linkedGiteaPR ?? null,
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
  const readChecks = getReadChecks(args, review, branch)
  const checkDetails = readChecks ?? []
  const detailNames = getCheckDetailNames(checkDetails, status)

  return {
    id: getWorktreeHostIdentity(args.worktree),
    checkDetailsContextKey: checksPanelAsyncResultKey(
      refreshIdentity,
      branch ?? '',
      review?.number ?? null,
      review?.githubRepository,
      review?.headSha
    ),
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
    summary: getRowSummary(status, review, checkDetails),
    detailNames,
    checks: checkDetails,
    checksRead: readChecks !== null,
    isRefreshing: outcome?.kind === 'loading',
    hasLinkedReview: hasLinkedReview(args.worktree)
  }
}

function getReviewSnapshot(
  args: ParentPrChecksRowSourceArgs & { worktree: Worktree; repo: Repo | null },
  branch: string | null,
  outcome: ParentPrChecksRefreshOutcome | undefined,
  hostedReviewEntry: ParentPrChecksCacheEntry<HostedReviewInfo> | undefined
): { review: HostedReviewInfo | null | undefined; hasCacheEntry: boolean } {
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

function isAuthoritativeReviewMiss(
  entry: HostedReviewCacheEntry<HostedReviewInfo> | undefined,
  worktree: Worktree,
  review: HostedReviewInfo
): boolean {
  if (
    entry?.data !== null ||
    entry.stale ||
    (entry.readOutcome === 'cached' && (entry.providerReadGeneration ?? 0) <= 0)
  ) {
    return false
  }
  const hint = entry.linkedReviewHintKey ?? ''
  const linkedHint = linkedReviewHintKey(getLinkedReviewHints(worktree))
  // GitHub-only misses retain the previous PR's hint even for an unlinked branch.
  return (
    hint === linkedHint ||
    (!linkedHint &&
      review.provider === 'github' &&
      hint === linkedReviewHintKey({ linkedGitHubPR: review.number }))
  )
}

function getReviewLabel(
  review: HostedReviewInfo | null | undefined,
  fallback: ReturnType<typeof getWorktreeCardPrDisplay>
): string | null {
  const provider = review?.provider ?? fallback?.provider
  const number = review?.number ?? fallback?.number
  if (provider === undefined || number === undefined) {
    return null
  }
  return provider === 'gitlab' ? `!${number}` : `#${number}`
}

function getReadChecks(
  args: ParentPrChecksRowSourceArgs & { repo: Repo | null },
  review: HostedReviewInfo | null | undefined,
  branch: string | null
): PRCheckDetail[] | null {
  if (!args.repo || !branch || review?.provider !== 'github') {
    return null
  }
  return getGitHubChecksEntry({ ...args, repo: args.repo }, review)?.data ?? null
}

function getCheckDetailNames(
  checks: readonly PRCheckDetail[],
  status: ParentPrChecksRowStatus
): string[] {
  const interesting = checks.filter(
    (check) =>
      check.conclusion === 'failure' ||
      check.conclusion === 'timed_out' ||
      (check.conclusion === 'cancelled' && status === 'cancelled') ||
      check.conclusion === 'action_required' ||
      check.conclusion === 'pending' ||
      check.conclusion === null ||
      check.status === 'queued' ||
      check.status === 'in_progress'
  )
  const ordered = [
    ...interesting.filter((check) => check.conclusion === 'action_required'),
    ...interesting.filter((check) => check.conclusion !== 'action_required')
  ]
  return ordered.slice(0, 2).map((check) => check.name)
}

function getGitHubChecksEntry(
  args: ParentPrChecksRowSourceArgs & { repo: Repo },
  review: HostedReviewInfo
): ParentPrChecksCacheEntry<PRCheckDetail[]> | undefined {
  const prRepo = review.githubRepository ?? null
  const withHead = getGitHubRepoCacheKey(
    args.repo.path,
    args.repo.id,
    prChecksCacheSuffix(review.number, prRepo, review.headSha),
    args.settings,
    args.repo.connectionId,
    args.repo.executionHostId,
    true
  )
  const withoutHead = getGitHubRepoCacheKey(
    args.repo.path,
    args.repo.id,
    prChecksCacheSuffix(review.number, prRepo),
    args.settings,
    args.repo.connectionId,
    args.repo.executionHostId,
    true
  )
  return args.checksCache[withHead] ?? args.checksCache[withoutHead]
}

function getHostedReviewEntry(
  args: ParentPrChecksRowSourceArgs & { repo: Repo | null },
  branch: string | null
): ParentPrChecksCacheEntry<HostedReviewInfo> | undefined {
  if (!args.repo || !branch) {
    return undefined
  }
  const key = getHostedReviewCacheKey(
    args.repo.path,
    branch,
    args.settings,
    args.repo.id,
    args.repo.connectionId,
    args.repo.executionHostId,
    true
  )
  return args.hostedReviewCache[key]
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

function getLinkedReviewHints(worktree: Worktree): Parameters<typeof linkedReviewHintKey>[0] {
  return {
    linkedGitHubPR: worktree.linkedPR ?? null,
    linkedGitLabMR: worktree.linkedGitLabMR ?? null,
    linkedBitbucketPR: worktree.linkedBitbucketPR ?? null,
    linkedAzureDevOpsPR: worktree.linkedAzureDevOpsPR ?? null,
    linkedGiteaPR: worktree.linkedGiteaPR ?? null
  }
}
