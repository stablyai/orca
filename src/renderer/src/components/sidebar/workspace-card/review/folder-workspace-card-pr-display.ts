import { getProviderChecksOutcome } from '../../../../../../shared/source-control/checks/provider-check-summary'
import type { AppState } from '@/store/types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { buildParentPrChecksRows } from '@/components/right-sidebar/hosted-review/folder-checks/parent-pr-checks-rows'
import type { ParentPrChecksRow } from '@/components/right-sidebar/hosted-review/folder-checks/parent-pr-checks-row-types'
import {
  classifyKnownReviewStatus,
  getRowCheckTone
} from '@/components/right-sidebar/hosted-review/folder-checks/parent-pr-checks-row-status'
import type { CheckStatus } from '../../../../../../shared/github/pull-requests/pull-request-types'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { WorktreeCardPrDisplay } from './worktree-card-pr-display'
import {
  deriveWorktreeCardPrDisplay,
  getWorktreeReviewCacheKeys
} from './worktree-card-pr-derivation'
import {
  getCardReviewReferenceRequest,
  pickCurrentCardReview
} from './worktree-card-current-review'
import { getFolderWorkspaceChildWorktrees } from '../../../../../../shared/folder-workspace-child-worktrees'

type FolderWorkspaceCardPrDisplayArgs = {
  /** The folder workspace's host identity (getFolderWorkspaceHostIdentity). */
  folderIdentity: string
  /** selectSidebarChildrenByParentIdentity */
  childrenByParentIdentity: ReadonlyMap<string, readonly Worktree[]>
  repoMap: ReadonlyMap<string, Repo>
  hostedReviewCache: AppState['hostedReviewCache'] | null
  prCache: AppState['prCache'] | null
  settings?: AppState['settings']
}

const REVIEW_STATUS_PRIORITY: Record<string, number> = {
  failure: 0,
  pending: 1,
  cancelled: 2,
  success: 3,
  neutral: 4
}

export function getFolderWorkspaceCardPrDisplay({
  folderIdentity,
  childrenByParentIdentity,
  repoMap,
  hostedReviewCache,
  prCache,
  settings
}: FolderWorkspaceCardPrDisplayArgs): WorktreeCardPrDisplay | null {
  const { childWorktrees, lineageChildrenByParentIdentity } = getFolderWorkspaceChildWorktrees(
    folderIdentity,
    childrenByParentIdentity
  )
  const attachedWorktrees = [
    ...childWorktrees,
    ...[...lineageChildrenByParentIdentity.values()].flat()
  ]

  const cache = {
    hostedReviewCache: hostedReviewCache ?? {},
    prCache: prCache ?? {},
    settings
  }
  const reviews = buildParentPrChecksRows({
    worktrees: attachedWorktrees,
    repoById: repoMap,
    settings: settings ?? null,
    hostedReviewCache: cache.hostedReviewCache,
    prCache: cache.prCache,
    // Folder cards only need the compact status icon; avoid check-detail cache fanout.
    checksCache: {}
  })
    .map((row) => folderRowReviewDisplay(row, repoMap, cache))
    .filter((review): review is WorktreeCardPrDisplay => review !== null)

  if (reviews.length === 0) {
    return null
  }

  return reviews.sort(compareReviewDisplays)[0] ?? null
}

type FolderReviewCache = {
  hostedReviewCache: AppState['hostedReviewCache']
  prCache: AppState['prCache']
  settings?: AppState['settings']
}

function folderRowReviewDisplay(
  row: ParentPrChecksRow,
  repoMap: ReadonlyMap<string, Repo>,
  cache: FolderReviewCache
): WorktreeCardPrDisplay | null {
  const display = parentPrChecksRowToCardDisplay(row)
  const repo = repoMap.get(row.worktree.repoId)
  if (!display || !repo) {
    return display
  }
  const { hostedReviewCacheKey, prCacheKey } = getWorktreeReviewCacheKeys(
    row.worktree,
    repo,
    cache.settings
  )
  const branchEntry = hostedReviewCacheKey
    ? cache.hostedReviewCache[hostedReviewCacheKey]
    : undefined
  const prEntry = prCacheKey ? cache.prCache[prCacheKey] : undefined
  const { prDisplay, prDisplayFetchedAt } = deriveWorktreeCardPrDisplay(
    row.worktree,
    branchEntry,
    prEntry
  )
  const request = getCardReviewReferenceRequest(row.worktree, repo, prDisplay)
  const current = pickCurrentCardReview(
    prDisplay,
    prDisplayFetchedAt,
    request,
    request ? cache.hostedReviewCache[request.key] : undefined
  )
  if (
    !current ||
    current === prDisplay ||
    !isHostedReviewInfo(current) ||
    current.provider === 'unsupported'
  ) {
    return display
  }
  const status = classifyKnownReviewStatus(current)
  const outcome = getFolderReviewOutcome(current)
  return {
    provider: current.provider,
    number: current.number,
    title: current.title,
    state: current.state,
    url: current.url,
    status: outcome === 'cancelled' ? 'failure' : outcome,
    ...(current.checksSummary &&
    ['failing', 'pending', 'cancelled', 'success', 'neutral'].includes(status)
      ? { checksSummary: current.checksSummary }
      : {})
  }
}

function isHostedReviewInfo(review: WorktreeCardPrDisplay): review is HostedReviewInfo {
  return 'updatedAt' in review && 'mergeable' in review
}

function parentPrChecksRowToCardDisplay(row: ParentPrChecksRow): WorktreeCardPrDisplay | null {
  if (!row.provider || row.provider === 'unsupported' || row.reviewNumber === null) {
    return null
  }
  return {
    provider: row.provider,
    number: row.reviewNumber,
    title: row.title,
    ...(row.reviewState ? { state: row.reviewState } : {}),
    ...(row.reviewUrl ? { url: row.reviewUrl } : {}),
    ...toFolderReviewTone(row)
  }
}

type FolderReviewTone = Pick<WorktreeCardPrDisplay, 'status' | 'checksSummary'>
export type FolderReviewOutcome = CheckStatus | 'cancelled'

function toFolderReviewTone(
  row: Pick<ParentPrChecksRow, 'status' | 'checkTone' | 'checksSummary'>
): FolderReviewTone {
  return {
    status: row.checkTone === 'cancelled' ? 'failure' : row.checkTone,
    // Review attention tones must not be reinterpreted as check outcomes.
    checksSummary: ['failing', 'pending', 'cancelled', 'success', 'neutral'].includes(row.status)
      ? row.checksSummary
      : undefined
  }
}

/** The folder card's tone for one review: conflicts and closed PRs fail, merged PRs pass. */
export function getFolderReviewOutcome(review: HostedReviewInfo): FolderReviewOutcome {
  const status = classifyKnownReviewStatus(review)
  const tone = toFolderReviewTone({
    status,
    checkTone: getRowCheckTone(status, review),
    checksSummary: review.checksSummary
  })
  return getProviderChecksOutcome(tone.checksSummary, tone.status ?? 'neutral')
}

/** Worst outcome of the PRs the N/M PRs badge counts; closed PRs are left out, as in its count. */
export function getFolderPrBadgeOutcome(reviews: readonly HostedReviewInfo[]): FolderReviewOutcome {
  return reviews
    .filter((review) => review.state !== 'closed')
    .map(getFolderReviewOutcome)
    .reduce<FolderReviewOutcome>(
      (worst, outcome) =>
        (REVIEW_STATUS_PRIORITY[outcome] ?? 4) < (REVIEW_STATUS_PRIORITY[worst] ?? 4)
          ? outcome
          : worst,
      'neutral'
    )
}

function compareReviewDisplays(left: WorktreeCardPrDisplay, right: WorktreeCardPrDisplay): number {
  return getReviewDisplayPriority(left) - getReviewDisplayPriority(right)
}

function getReviewDisplayPriority(review: WorktreeCardPrDisplay): number {
  return review.status
    ? (REVIEW_STATUS_PRIORITY[getProviderChecksOutcome(review.checksSummary, review.status)] ?? 4)
    : 5
}
