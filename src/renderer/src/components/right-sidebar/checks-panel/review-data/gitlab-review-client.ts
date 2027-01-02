import type { PRComment } from '#shared/github/comments/comment-types'
import type {
  GitLabDiscussionResolveResult,
  GitLabProjectRef,
  GitLabWorkItemDetails
} from '#shared/gitlab/gitlab-types'
import { gitLabApiFor } from '@/runtime/repository-gitlab/gitlab-owner-api'
import type { HostedReviewInfo as ChecksPanelReview } from '#shared/source-control/hosted-review/hosted-review-contracts'

export function isGitLabChecksPanelReview(
  review: ChecksPanelReview | null
): review is ChecksPanelReview & { provider: 'gitlab' } {
  return review?.provider === 'gitlab'
}

export function gitLabMRCommentsToPRComments(
  comments: GitLabWorkItemDetails['comments'] | undefined,
  savedResolutions: ReadonlyMap<string, boolean>
): PRComment[] {
  return (comments ?? []).map((comment) => {
    // Omit open-ended GitLab award names; the shared renderer expects GitHub reaction enums.
    const { reactions: _reactions, ...compatibleComment } = comment
    const isResolved = savedResolutions.get(comment.threadId ?? '')
    return isResolved === undefined ? compatibleComment : { ...compatibleComment, isResolved }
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

const inFlightDiscussionResolutions = new Map<
  string,
  { discussionId: string; resolved: boolean; result: Promise<GitLabDiscussionResolveResult> }
>()
/** One map per running details read: the discussions saved since it began, which its reply may miss. */
export const gitLabResolutionsSavedDuringReads = new Set<Map<string, boolean>>()
const inFlightDiscussionListeners = new Set<() => void>()
const notifyInFlightDiscussions = (): void => {
  inFlightDiscussionListeners.forEach((listener) => listener())
}

/** The changes still being saved, and a promise for the next answer to any of them. */
export function gitLabDiscussionResolutionsInFlight(): {
  resolutions: [discussionId: string, resolved: boolean][]
  nextAnswer: Promise<unknown>
} {
  const requests = [...inFlightDiscussionResolutions.values()]
  return {
    resolutions: requests.map(({ discussionId, resolved }) => [discussionId, resolved]),
    nextAnswer: Promise.race(requests.map(({ result }) => result)).catch(() => undefined)
  }
}

export function isGitLabDiscussionResolutionInFlight(discussionId: string): boolean {
  return [...inFlightDiscussionResolutions.values()].some(
    (request) => request.discussionId === discussionId
  )
}

export function subscribeGitLabDiscussionResolutionsInFlight(listener: () => void): () => void {
  inFlightDiscussionListeners.add(listener)
  return () => inFlightDiscussionListeners.delete(listener)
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
  const projectKey = args.projectRef ? `${args.projectRef.host}/${args.projectRef.path}` : ''
  const inFlightKey = `${args.repoOwnerExecutionHostId ?? ''}\u0000${args.repoId ?? args.repoPath}\u0000${projectKey}\u0000${args.iid}\u0000${args.discussionId}`
  const inFlight = inFlightDiscussionResolutions.get(inFlightKey)
  if (inFlight?.resolved === args.resolved) {
    return inFlight.result
  }
  if (inFlight) {
    // Why: overlapping opposite requests can settle in either order, so send this one after the first.
    await inFlight.result.catch(() => undefined)
    return resolveGitLabMRDiscussionForChecks(args)
  }
  const result = gitLabApiFor(args).resolveMRDiscussion({
    repoPath: args.repoPath,
    repoId: args.repoId,
    iid: args.iid,
    discussionId: args.discussionId,
    resolved: args.resolved,
    projectRef: args.projectRef
  })
  inFlightDiscussionResolutions.set(inFlightKey, {
    discussionId: args.discussionId,
    resolved: args.resolved,
    result
  })
  notifyInFlightDiscussions()
  try {
    const answer = await result
    if (answer.ok) {
      for (const saved of gitLabResolutionsSavedDuringReads) {
        saved.set(args.discussionId, args.resolved)
      }
    }
    return answer
  } finally {
    inFlightDiscussionResolutions.delete(inFlightKey)
    notifyInFlightDiscussions()
  }
}
