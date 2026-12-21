import type { PRInfo } from '../../../../../../shared/github/pull-requests/pull-request-types'
import type {
  HostedReviewInfo,
  HostedReviewInfo as ChecksPanelReview,
  HostedReviewProvider
} from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { hostedReviewInfoFromGitHubPRInfo as gitHubPRToChecksPanelReview } from '../../../../../../shared/source-control/hosted-review/hosted-review-github'
import { isGitHubPRSuppressed } from '../../../../../../shared/worktree/hosted-review/github-pr-suppression'

export type ChecksPanelReviewSelectionInput = {
  hostedReview: HostedReviewInfo | null | undefined
  pr: PRInfo | null | undefined
  linkedPR: number | null
  suppressedGitHubPR: number | null
  linkedGitLabMR: number | null
  linkedBitbucketPR: number | null
  linkedAzureDevOpsPR: number | null
  linkedGiteaPR: number | null
}

export function isDetailedChecksPanelReviewProvider(
  provider: HostedReviewProvider | null | undefined
): provider is 'github' | 'gitlab' {
  return provider === 'github' || provider === 'gitlab'
}

export function isNonGitHubHostedReview(
  review: HostedReviewInfo | null | undefined
): review is HostedReviewInfo {
  return review != null && review.provider !== 'github' && review.provider !== 'unsupported'
}

export function resolveChecksPanelCreateProviderInput(args: {
  snapshotProvider: HostedReviewProvider | null | undefined
  linkedGitLabMR: number | null
  linkedBitbucketPR: number | null
  linkedAzureDevOpsPR: number | null
  linkedGiteaPR: number | null
}): HostedReviewProvider | null | undefined {
  if (
    args.snapshotProvider &&
    args.snapshotProvider !== 'github' &&
    args.snapshotProvider !== 'unsupported'
  ) {
    return args.snapshotProvider
  }
  const linkedNonGitHubProvider: HostedReviewProvider | undefined =
    args.linkedGitLabMR != null
      ? 'gitlab'
      : args.linkedBitbucketPR != null
        ? 'bitbucket'
        : args.linkedAzureDevOpsPR != null
          ? 'azure-devops'
          : args.linkedGiteaPR != null
            ? 'gitea'
            : undefined
  return linkedNonGitHubProvider ?? args.snapshotProvider
}

export function selectChecksPanelReview({
  hostedReview,
  pr,
  linkedPR,
  suppressedGitHubPR,
  linkedGitLabMR,
  linkedBitbucketPR,
  linkedAzureDevOpsPR,
  linkedGiteaPR
}: ChecksPanelReviewSelectionInput): ChecksPanelReview | null {
  if (isNonGitHubHostedReview(hostedReview)) {
    return hostedReview
  }
  const hasNonGitHubLinkedReview =
    linkedGitLabMR !== null ||
    linkedBitbucketPR !== null ||
    linkedAzureDevOpsPR !== null ||
    linkedGiteaPR !== null
  if (hasNonGitHubLinkedReview) {
    return null
  }
  if (pr && linkedPR !== null && pr.number !== linkedPR) {
    return null
  }
  if (pr && isGitHubPRSuppressed({ linkedPR, suppressedGitHubPR }, pr.number)) {
    return null
  }
  return pr ? gitHubPRToChecksPanelReview(pr) : null
}
