import type { PRComment } from '../../../../../../shared/github/comments/comment-types'
import type {
  GitLabDiscussionResolveResult,
  GitLabProjectRef,
  GitLabWorkItemDetails
} from '../../../../../../shared/gitlab/gitlab-types'
import { gitLabApiFor } from '@/runtime/repository-gitlab/gitlab-owner-api'
import type { HostedReviewInfo as ChecksPanelReview } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'

export function isGitLabChecksPanelReview(
  review: ChecksPanelReview | null
): review is ChecksPanelReview & { provider: 'gitlab' } {
  return review?.provider === 'gitlab'
}

export function gitLabMRCommentsToPRComments(
  comments: GitLabWorkItemDetails['comments'] | undefined
): PRComment[] {
  return (comments ?? []).map((comment) => {
    const { reactions: _reactions, ...compatibleComment } = comment
    // Omit open-ended GitLab award names; the shared renderer expects GitHub reaction enums.
    return compatibleComment
  })
}

export async function fetchGitLabMRDetailsForChecks(args: {
  repoPath: string
  repoId?: string
  iid: number
  repoOwnerExecutionHostId?: string
  background?: boolean
  projectRef?: GitLabProjectRef
}): Promise<GitLabWorkItemDetails | null> {
  return gitLabApiFor(args).workItemDetails({
    repoPath: args.repoPath,
    repoId: args.repoId,
    repoOwnerExecutionHostId: args.repoOwnerExecutionHostId,
    iid: args.iid,
    type: 'mr',
    includeReviewDetails: false,
    projectRef: args.projectRef,
    ...(args.background ? { background: true } : {})
  })
}

export async function resolveGitLabMRDiscussionForChecks(args: {
  repoPath: string
  repoId?: string
  iid: number
  discussionId: string
  resolved: boolean
  repoOwnerExecutionHostId?: string
  projectRef?: GitLabProjectRef
}): Promise<GitLabDiscussionResolveResult> {
  return gitLabApiFor(args).resolveMRDiscussion({
    repoPath: args.repoPath,
    repoId: args.repoId,
    iid: args.iid,
    discussionId: args.discussionId,
    resolved: args.resolved,
    projectRef: args.projectRef
  })
}
