import type { HostedReviewInfo } from '../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { LinkedReviewHints } from './hosted-review-cache-identity'
import type { HostedReviewFetchOptions } from './hosted-review-cache-state'

type FetchHostedReviewForBranch = (
  repoPath: string,
  branch: string,
  options?: HostedReviewFetchOptions & LinkedReviewHints
) => Promise<HostedReviewInfo | null>

type RefreshHostedReviewCardArgs = {
  repoPath: string
  repoId: string
  branch: string
  /** The active worktree's HEAD; repoPath's own HEAD may be another branch's checkout. */
  currentHeadOid?: string | null
  expectedReview?: HostedReviewFetchOptions['expectedReview']
  userRefresh?: boolean
  admissionTier?: 'interactive' | 'status' | 'background'
  linkedGitHubPR?: number | null
  fallbackGitHubPR?: number | null
  linkedGitLabMR?: number | null
  linkedBitbucketPR?: number | null
  linkedAzureDevOpsPR?: number | null
  linkedGiteaPR?: number | null
  repoOwnerExecutionHostId?: string
}

export function refreshHostedReviewCard(
  fetchHostedReviewForBranch: FetchHostedReviewForBranch,
  args: RefreshHostedReviewCardArgs
): Promise<HostedReviewInfo | null> {
  const fallbackGitHubPR = args.linkedGitHubPR == null ? (args.fallbackGitHubPR ?? null) : null
  return fetchHostedReviewForBranch(args.repoPath, args.branch, {
    force: true,
    ...(args.expectedReview ? { expectedReview: args.expectedReview } : {}),
    ...(args.userRefresh === true ? { userRefresh: true } : {}),
    repoId: args.repoId,
    currentHeadOid: args.currentHeadOid ?? null,
    ...(args.admissionTier ? { admissionTier: args.admissionTier } : {}),
    repoOwnerExecutionHostId: args.repoOwnerExecutionHostId,
    // Every caller follows a user act (Refresh, or a review created, linked or edited), so it may start a stopped WSL distro (E9).
    wakeWslDistro: true,
    linkedGitHubPR: args.linkedGitHubPR ?? null,
    ...(fallbackGitHubPR !== null ? { fallbackGitHubPR } : {}),
    linkedGitLabMR: args.linkedGitLabMR ?? null,
    linkedBitbucketPR: args.linkedBitbucketPR ?? null,
    linkedAzureDevOpsPR: args.linkedAzureDevOpsPR ?? null,
    linkedGiteaPR: args.linkedGiteaPR ?? null
  })
}
