import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { HostedReviewProvider } from '../../../../../shared/source-control/hosted-review/hosted-review-contracts'

export type HostedReviewWorkItemSource = {
  provider: HostedReviewProvider
  number: number
  title: string
  state?: GitHubWorkItem['state'] | null
  url?: string | null
  updatedAt?: string | null
  headSha?: string | null
  baseRefName?: string | null
  reviewDecision?: GitHubWorkItem['reviewDecision']
}

export function hostedReviewToGitHubWorkItem(
  review: HostedReviewWorkItemSource | null | undefined,
  repoId: string | null | undefined,
  options?: {
    branchName?: string | null
    repoHostId?: ExecutionHostId | null
  }
): GitHubWorkItem | null {
  if (!review?.url || !repoId || review.provider !== 'github') {
    return null
  }
  return {
    id: review.url,
    type: 'pr',
    number: review.number,
    title: review.title,
    state: review.state ?? 'open',
    url: review.url,
    labels: [],
    updatedAt: review.updatedAt || new Date().toISOString(),
    author: null,
    headSha: review.headSha ?? undefined,
    baseRefName: review.baseRefName ?? undefined,
    branchName: options?.branchName ?? undefined,
    reviewDecision: review.reviewDecision,
    repoId,
    ...(options?.repoHostId ? { repoHostId: options.repoHostId } : {})
  }
}
