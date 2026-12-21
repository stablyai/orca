import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { PRInfo } from '../../../../../../shared/github/pull-requests/pull-request-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { isGitHubPRSuppressed } from '../../../../../../shared/worktree/hosted-review/github-pr-suppression'

type LinkedReviewMetadataProvider = Exclude<HostedReviewInfo['provider'], 'unsupported'>

export function isCachedMergedBranchPRCurrentForWorktree(
  cachedPR: PRInfo | HostedReviewInfo | null | undefined,
  worktree: Pick<Worktree, 'head'>
): boolean {
  return (
    cachedPR?.state === 'merged' &&
    typeof cachedPR.headSha === 'string' &&
    cachedPR.headSha.length > 0 &&
    typeof worktree.head === 'string' &&
    worktree.head.length > 0 &&
    // A merged PR still belongs to a worktree behind web/update-branch commits; match main’s containment rule.
    (cachedPR.headSha === worktree.head || cachedPR.confirmedContainedHeadOid === worktree.head)
  )
}

type LinkedReviewNumbers = {
  linkedPR: number | null
  linkedGitLabMR: number | null
  linkedBitbucketPR: number | null
  linkedAzureDevOpsPR: number | null
  linkedGiteaPR: number | null
  linkedAtomGitPR: number | null
}

export type WorktreeCardPrDisplay =
  | HostedReviewInfo
  | {
      provider: LinkedReviewMetadataProvider
      number: number
      title: string
      isPlaceholder?: true
      state?: HostedReviewInfo['state']
      url?: string
      status?: HostedReviewInfo['status']
      checksSummary?: HostedReviewInfo['checksSummary']
    }

type WorktreeCardPrDisplayOptions = {
  reviewHintKey?: string
  /** GitHub PR number proven by a branch-scoped lookup. */
  branchLookupGitHubPRNumber?: number | null
  suppressedGitHubPR?: number | null
}

function getLinkedReviewNumber(
  provider: LinkedReviewMetadataProvider,
  links: LinkedReviewNumbers
): number | null {
  switch (provider) {
    case 'github':
      return links.linkedPR
    case 'gitlab':
      return links.linkedGitLabMR
    case 'bitbucket':
      return links.linkedBitbucketPR
    case 'azure-devops':
      return links.linkedAzureDevOpsPR
    case 'gitea':
      return links.linkedGiteaPR
    case 'atomgit':
      return links.linkedAtomGitPR
  }
}

function makeLinkedReviewFallback(
  provider: LinkedReviewMetadataProvider,
  number: number,
  review: HostedReviewInfo | null | undefined,
  t: Translate = translate
): WorktreeCardPrDisplay {
  const isMergeRequest = provider === 'gitlab'
  const unavailable = isMergeRequest
    ? t(
        'auto.components.sidebar.worktreeCardPrDisplay.mrDetailsUnavailable',
        'MR details unavailable'
      )
    : t(
        'auto.components.sidebar.worktreeCardPrDisplay.prDetailsUnavailable',
        'PR details unavailable'
      )
  const loading = isMergeRequest
    ? t('auto.components.sidebar.worktreeCardPrDisplay.loadingMr', 'Loading MR...')
    : t('auto.components.sidebar.worktreeCardPrDisplay.loadingPr', 'Loading PR...')
  return {
    provider,
    number,
    isPlaceholder: true,
    // Persisted review links must remain visible while provider details warm up.
    title: review === null ? unavailable : loading
  }
}

export function getWorktreeCardPrDisplay(
  review: HostedReviewInfo | null | undefined,
  linkedPR: number | null,
  linkedGitLabMR: number | null = null,
  linkedBitbucketPR: number | null = null,
  linkedAzureDevOpsPR: number | null = null,
  linkedGiteaPR: number | null = null,
  linkedAtomGitPR: number | null = null,
  options: WorktreeCardPrDisplayOptions = {},
  t?: Translate
): WorktreeCardPrDisplay | null {
  const links = {
    linkedPR,
    linkedGitLabMR,
    linkedBitbucketPR,
    linkedAzureDevOpsPR,
    linkedGiteaPR,
    linkedAtomGitPR
  }
  const hasLinkedReview =
    linkedPR !== null ||
    linkedGitLabMR !== null ||
    linkedBitbucketPR !== null ||
    linkedAzureDevOpsPR !== null ||
    linkedGiteaPR !== null ||
    linkedAtomGitPR !== null
  if (
    review?.provider === 'github' &&
    isGitHubPRSuppressed(
      { linkedPR, suppressedGitHubPR: options.suppressedGitHubPR ?? null },
      review.number
    )
  ) {
    return null
  }
  if (review) {
    if (review.provider === 'unsupported') {
      return review
    }
    const linkedReviewNumber = getLinkedReviewNumber(review.provider, links)
    if (linkedReviewNumber === null) {
      if (review.provider !== 'github' && review.provider !== 'gitlab') {
        return review
      }
      // Why: GitHub refreshes retain a linked-style request hint; trust only the separately recorded branch-lookup provenance.
      if (
        !hasLinkedReview &&
        review.provider === 'github' &&
        options.branchLookupGitHubPRNumber != null &&
        options.branchLookupGitHubPRNumber === review.number
      ) {
        return review
      }
      // Linked lookups can outlive their requesting metadata; only neutral branch results are safe when unlinked.
      return options.reviewHintKey === '' ? review : null
    }
    if (review.number === linkedReviewNumber) {
      return review
    }
    return makeLinkedReviewFallback(review.provider, linkedReviewNumber, undefined, t)
  }

  if (linkedPR !== null) {
    return makeLinkedReviewFallback('github', linkedPR, review, t)
  }

  if (linkedGitLabMR !== null) {
    return makeLinkedReviewFallback('gitlab', linkedGitLabMR, review, t)
  }

  if (linkedBitbucketPR !== null) {
    return makeLinkedReviewFallback('bitbucket', linkedBitbucketPR, review, t)
  }

  if (linkedAzureDevOpsPR !== null) {
    return makeLinkedReviewFallback('azure-devops', linkedAzureDevOpsPR, review, t)
  }

  if (linkedGiteaPR !== null) {
    return makeLinkedReviewFallback('gitea', linkedGiteaPR, review, t)
  }

  if (linkedAtomGitPR !== null) {
    return makeLinkedReviewFallback('atomgit', linkedAtomGitPR, review, t)
  }

  return null
}
