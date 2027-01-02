import type { PRCheckDetail } from '#shared/github/checks/check-types'
import type { PRComment } from '#shared/github/comments/comment-types'
import type {
  CheckStatus,
  GitHubAssignableUser,
  GitHubPRFile,
  GitHubPRReviewSummary,
  PRInfo,
  PRReviewDecision,
  PRState
} from '#shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItemDetails } from '#shared/github/work-items/work-item-types'
import type {
  GitLabAssignableUser,
  GitLabProjectRef,
  GitLabWorkItemDetails,
  MRComment,
  MRState
} from '#shared/gitlab/gitlab-types'
import {
  gitLabPipelineJobsToPRChecks,
  gitLabPipelineToPRCheck
} from '#shared/source-control/checks/gitlab/gitlab-pipeline-checks'
import type {
  HostedReviewDecision,
  HostedReviewInfo
} from '#shared/source-control/hosted-review/hosted-review-contracts'
import type { PrBranchReview, PrSidebarLoadDeps } from './mobile-pr-sidebar-state'

export function isSupportedPrPanelProvider(
  provider: string | null | undefined
): provider is 'github' | 'gitlab' {
  return provider === 'github' || provider === 'gitlab'
}

export function formatReviewNumber(provider: 'github' | 'gitlab', number: number): string {
  return provider === 'gitlab' ? `!${number}` : `#${number}`
}

export function gitlabResourceKey(
  number: number,
  projectRef: GitLabProjectRef | null | undefined,
  url: string
): string {
  return projectRef
    ? `gitlab:${projectRef.host}/${projectRef.path}!${number}`
    : `gitlab:${url || number}`
}

function mapMrStateToPrState(state: MRState): PRState {
  return state === 'opened' || state === 'locked' ? 'open' : state
}

function mapHostedDecisionToPrDecision(
  decision: HostedReviewDecision | undefined
): PRReviewDecision | null {
  switch (decision) {
    case 'approved':
      return 'APPROVED'
    case 'changes_requested':
      return 'CHANGES_REQUESTED'
    case 'review_required':
      return 'REVIEW_REQUIRED'
    case null:
    case undefined:
      return null
  }
}

function gitlabReviewToPrInfo(review: HostedReviewInfo): PRInfo {
  return {
    number: review.number,
    title: review.title,
    state: review.state,
    url: review.url,
    checksStatus: review.status,
    ...(review.checksSummary ? { checksSummary: review.checksSummary } : {}),
    updatedAt: review.updatedAt,
    mergeable: review.mergeable,
    reviewDecision: review.reviewDecision ?? null,
    ...(review.mergeStateStatus !== undefined ? { mergeStateStatus: review.mergeStateStatus } : {}),
    ...(review.headSha ? { headSha: review.headSha } : {}),
    ...(review.baseRefName ? { baseRefName: review.baseRefName } : {}),
    ...(review.conflictSummary ? { conflictSummary: review.conflictSummary } : {}),
    // Match desktop mergeMR default ('merge') instead of GitHub's 'squash' fallback.
    mergeMethodSettings: {
      defaultMethod: 'merge',
      allowedMethods: { merge: true, squash: true, rebase: true }
    }
  }
}

export async function loadGitLabBranchReview(
  deps: Pick<PrSidebarLoadDeps, 'fetchWorktreeGitHubPRLink' | 'fetchForBranch'>,
  args: { worktreeId: string; branch: string; headSha?: string | null; refresh?: boolean }
): Promise<PrBranchReview> {
  const link = await deps.fetchWorktreeGitHubPRLink(args.worktreeId)
  const outcome = await deps.fetchForBranch(args.worktreeId, {
    branch: args.branch,
    linkedGitLabMR: link.linkedGitLabMR,
    currentHeadOid: args.headSha ?? null,
    force: args.refresh,
    userRefresh: args.refresh
  })
  if (!outcome.ok) {
    throw new Error(outcome.error)
  }
  if (!outcome.result || outcome.result.provider !== 'gitlab') {
    return { kind: 'none' }
  }
  return {
    kind: 'found',
    provider: 'gitlab',
    pr: gitlabReviewToPrInfo(outcome.result),
    gitlabProject: outcome.result.gitlabProject ?? null,
    pushTarget: link.pushTarget,
    linkedPRNumber: link.linkedGitLabMR
  }
}

export function gitlabMrCommentsToPrComments(comments: readonly MRComment[]): PRComment[] {
  return comments.map(({ reactions: _reactions, threadId, ...rest }) =>
    // Host sets threadId on every note, but only resolvable notes carry isResolved; keep plain notes standalone.
    rest.isResolved === undefined ? rest : { ...rest, ...(threadId ? { threadId } : {}) }
  )
}

function gitlabDetailsToChecks(
  details: Pick<GitLabWorkItemDetails, 'pipeline' | 'pipelineJobs' | 'headSha'>,
  fallbackHeadSha?: string | null
): PRCheckDetail[] {
  const jobChecks = gitLabPipelineJobsToPRChecks(details.pipelineJobs ?? [])
  if (jobChecks.length > 0) {
    return jobChecks
  }
  if (details.pipeline) {
    return [
      gitLabPipelineToPRCheck(
        details.pipeline,
        'Pipeline',
        details.headSha ?? fallbackHeadSha ?? undefined
      )
    ]
  }
  return []
}

function toAssignableUser(user: GitLabAssignableUser): GitHubAssignableUser {
  return { login: user.username, name: user.name, avatarUrl: user.avatarUrl }
}

/** Adapt GitLab MR details onto the sidebar's shared GitHubWorkItemDetails & PRCheckDetail shapes. */
export function gitlabDetailsToSidebarDetails(
  details: GitLabWorkItemDetails,
  fallbackHeadSha?: string | null
): {
  details: GitHubWorkItemDetails
  checks: PRCheckDetail[]
  pipelineCheckStatus?: CheckStatus
} {
  const approvedBy = details.approvalState?.approvedBy ?? []
  const approvedUsernames = new Set(approvedBy.map((user) => user.username.toLowerCase()))
  const latestReviews: GitHubPRReviewSummary[] = approvedBy.map((user) => ({
    login: user.username,
    state: 'APPROVED',
    avatarUrl: user.avatarUrl || null
  }))
  const reviewRequests: GitHubAssignableUser[] = (details.reviewers ?? [])
    .filter((reviewer) => !approvedUsernames.has(reviewer.username.toLowerCase()))
    .map(toAssignableUser)
  const files: GitHubPRFile[] | undefined = details.files?.map((file) => ({
    path: file.path,
    ...(file.oldPath ? { oldPath: file.oldPath } : {}),
    status: file.status,
    additions: file.additions,
    deletions: file.deletions,
    isBinary: file.isBinary
  }))
  const adapted: GitHubWorkItemDetails = {
    item: {
      id: details.item.id,
      type: 'pr',
      number: details.item.number,
      title: details.item.title,
      state: mapMrStateToPrState(details.item.state),
      url: details.item.url,
      labels: details.item.labels,
      updatedAt: details.item.updatedAt,
      author: details.item.author,
      ...(details.item.branchName ? { branchName: details.item.branchName } : {}),
      ...(details.item.baseRefName ? { baseRefName: details.item.baseRefName } : {}),
      ...(details.headSha ? { headSha: details.headSha } : {}),
      reviewDecision: mapHostedDecisionToPrDecision(details.item.reviewDecision),
      reviewRequests,
      latestReviews,
      ...(details.item.mergeable ? { mergeable: details.item.mergeable } : {})
    },
    body: details.body,
    comments: gitlabMrCommentsToPrComments(details.comments),
    ...(details.headSha ? { headSha: details.headSha } : {}),
    ...(details.baseSha ? { baseSha: details.baseSha } : {}),
    ...(files ? { files } : {})
  }
  const pipelineCheckStatus = details.pipeline?.checkStatus
  return {
    details: adapted,
    checks: gitlabDetailsToChecks(details, fallbackHeadSha),
    // Keep the host's pipeline verdict separate from job rows so required manual jobs stay pending.
    ...(pipelineCheckStatus ? { pipelineCheckStatus } : {})
  }
}
