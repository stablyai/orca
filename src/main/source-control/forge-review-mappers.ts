import type { HostedReviewInfo } from '../../shared/source-control/hosted-review/hosted-review-contracts'
import { hostedReviewInfoFromGitHubPRInfo } from '../../shared/source-control/hosted-review/hosted-review-github'
import type { PRInfo } from '../../shared/github/pull-requests/pull-request-types'
import type { MRInfo } from '../../shared/gitlab/gitlab-types'
import type { AzureDevOpsPullRequestInfo } from '../azure-devops/pull-request-mappers'
import type { BitbucketPullRequestInfo } from '../bitbucket/pull-request-mappers'
import type { GiteaPullRequestInfo } from '../gitea/pull-request-mappers'

// Only GitHub's UNKNOWN means "still computing"; these providers return it when they report nothing.
function unreportedMergeability(
  mergeable: HostedReviewInfo['mergeable']
): Pick<HostedReviewInfo, 'mergeableUnreported'> {
  return mergeable === 'UNKNOWN' ? { mergeableUnreported: true } : {}
}

export function mapGitHubReview(pr: PRInfo): HostedReviewInfo {
  return hostedReviewInfoFromGitHubPRInfo(pr)
}

function mapGitLabReviewState(state: MRInfo['state']): HostedReviewInfo['state'] {
  if (state === 'opened' || state === 'locked') {
    return 'open'
  }
  return state
}

export function mapGitLabReview(mr: MRInfo): HostedReviewInfo {
  return {
    provider: 'gitlab',
    number: mr.number,
    title: mr.title,
    state: mapGitLabReviewState(mr.state),
    url: mr.url,
    status: mr.pipelineStatus,
    updatedAt: mr.updatedAt,
    mergeable: mr.mergeable,
    ...(mr.mergeStateStatus !== undefined ? { mergeStateStatus: mr.mergeStateStatus } : {}),
    ...(mr.headSha ? { headSha: mr.headSha } : {}),
    ...(mr.baseRefName ? { baseRefName: mr.baseRefName } : {}),
    ...(mr.projectRef ? { gitlabProject: mr.projectRef } : {}),
    ...(mr.conflictSummary ? { conflictSummary: mr.conflictSummary } : {})
  }
}

export function mapBitbucketReview(pr: BitbucketPullRequestInfo): HostedReviewInfo {
  return {
    provider: 'bitbucket',
    number: pr.number,
    title: pr.title,
    state: pr.state,
    url: pr.url,
    status: pr.status,
    ...(pr.checksSummary ? { checksSummary: pr.checksSummary } : {}),
    updatedAt: pr.updatedAt,
    mergeable: pr.mergeable,
    ...(pr.bitbucketMergeability ? { bitbucketMergeability: pr.bitbucketMergeability } : {}),
    ...unreportedMergeability(pr.mergeable),
    ...(pr.headSha ? { headSha: pr.headSha } : {})
  }
}

export function mapAzureDevOpsReview(pr: AzureDevOpsPullRequestInfo): HostedReviewInfo {
  return {
    provider: 'azure-devops',
    number: pr.number,
    title: pr.title,
    state: pr.state,
    url: pr.url,
    status: pr.status,
    ...(pr.checksSummary ? { checksSummary: pr.checksSummary } : {}),
    updatedAt: pr.updatedAt,
    mergeable: pr.mergeable,
    ...unreportedMergeability(pr.mergeable),
    ...(pr.headSha ? { headSha: pr.headSha } : {})
  }
}

export function mapGiteaReview(pr: GiteaPullRequestInfo): HostedReviewInfo {
  return {
    provider: 'gitea',
    number: pr.number,
    title: pr.title,
    state: pr.state,
    url: pr.url,
    status: pr.status,
    updatedAt: pr.updatedAt,
    mergeable: pr.mergeable,
    ...unreportedMergeability(pr.mergeable),
    ...(pr.headSha ? { headSha: pr.headSha } : {})
  }
}
