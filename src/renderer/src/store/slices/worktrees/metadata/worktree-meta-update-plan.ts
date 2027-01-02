import { displayNameUpdatePinsLabel } from '#shared/worktree/metadata/display-name-provenance'
import { normalizeGitHubPRSuppressionUpdate } from '#shared/worktree/hosted-review/github-pr-suppression'
import { normalizeWorkspaceAttachmentUpdate } from '#shared/workspace-attachments/workspace-attachments'
import type { WorkspaceAttachmentMutation } from '#shared/workspace-attachments/workspace-attachment-mutation'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '#shared/sidebar-list/feed/sidebar-inputs-switch'
import { belongsToAnotherBranch } from '#shared/worktree/hosted-review/hosted-review-branch-ownership'
import { linksNewHostedReview } from '#shared/worktree/hosted-review/hosted-review-links'
import type { Repo } from '#shared/repository/repo-types'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type { GitPushTarget, Worktree } from '#shared/worktree/types'
import { resolveReviewRepository } from '@/lib/source-control/review/review-owner'
import { hasChangedHostedReviewLinkUpdates } from './hosted-review-link-mutation'
import { getHostedReviewPushTargetLookup } from './hosted-review-push-target'

/** The head branch of a pull request the user linked by number, as looked up for one checkout. */
type LinkedPullRequestTarget = {
  prNumber: number
  /** The branch checked out when the lookup started. */
  branch: string
  pushTarget: GitPushTarget | undefined
}

export type WorktreeMetaUpdatePlan = {
  updates: Partial<WorktreeMeta>
  /** The repository whose hosted review must be read again, when its link changed. */
  reviewRepo: Repo | undefined
  reviewBranch: string | undefined
}

export function branchNameOf(worktree: Pick<Worktree, 'branch'>): string {
  return worktree.branch.replace(/^refs\/heads\//, '')
}

/** Everything one metadata edit writes, given the worktree as it is now. */
export function planWorktreeMetaUpdate({
  worktree,
  mutation,
  linkedPullRequest,
  linkedOnBranch,
  repos,
  now
}: {
  worktree: Worktree | undefined
  mutation: Partial<WorktreeMeta> & WorkspaceAttachmentMutation
  linkedPullRequest: LinkedPullRequestTarget | null
  /** The branch a newly linked review belongs to, when it may not be the one shown. */
  linkedOnBranch?: string | null
  repos: Parameters<typeof resolveReviewRepository>[0]
  now: number
}): WorktreeMetaUpdatePlan {
  const requested = normalizeGitHubPRSuppressionUpdate(
    normalizeWorkspaceAttachmentUpdate(worktree, mutation),
    worktree?.linkedPR
  )
  const linksReview = worktree !== undefined && linksNewHostedReview(requested, worktree)
  const owner =
    worktree && branchNameOf({ branch: (linksReview && linkedOnBranch) || worktree.branch })
  const changesReview =
    worktree !== undefined && hasChangedHostedReviewLinkUpdates(requested, worktree)
  return {
    updates: {
      ...requested,
      ...renameFields(requested),
      ...pushTargetFields(worktree, requested, linkedPullRequest, owner ?? ''),
      // For a switch made while Orca is closed, before the push target is known.
      ...(linksReview ? { reviewLinkBranch: (linkedOnBranch !== null && owner) || undefined } : {}),
      // Why: bump on comment edits so the time-decay sort doesn't drop a just-touched worktree, but only
      // until the host owns the stamps: then a comment edit is not a Recent event.
      ...('comment' in requested && !ORCA_SIDEBAR_INPUTS_IS_MAIN ? { lastActivityAt: now } : {})
    },
    reviewRepo: changesReview ? (resolveReviewRepository(repos, worktree) ?? undefined) : undefined,
    reviewBranch: worktree && branchNameOf(worktree)
  }
}

/** A name the user typed ends any rename still waiting on the agent's first message. */
function renameFields(requested: Partial<WorktreeMeta>): Partial<WorktreeMeta> {
  return 'displayName' in requested
    ? {
        displayNameIsPinned: displayNameUpdatePinsLabel(requested.displayName),
        pendingFirstAgentMessageRename: false,
        firstAgentMessageRenameError: null
      }
    : {}
}

/** Pushes go to the selected review's branch, never to the branch of one selected before it. */
function pushTargetFields(
  worktree: Worktree | undefined,
  requested: Partial<WorktreeMeta>,
  linkedPullRequest: LinkedPullRequestTarget | null,
  owner: string
): Pick<Partial<WorktreeMeta>, 'pushTarget'> {
  if (!worktree) {
    return {}
  }
  // The lookup can finish after the user switched branches or picked another review.
  const lookedUp =
    linkedPullRequest &&
    linkedPullRequest.prNumber === requested.linkedPR &&
    linkedPullRequest.branch === branchNameOf(worktree)
      ? linkedPullRequest.pushTarget
      : undefined
  if (lookedUp) {
    return { pushTarget: owner ? { ...lookedUp, localBranchName: owner } : lookedUp }
  }
  if (requested.pushTarget !== undefined) {
    return owner && !requested.pushTarget.localBranchName
      ? { pushTarget: { ...requested.pushTarget, localBranchName: owner } }
      : {}
  }
  // Beside the previous branch's target, the new link would be cleared as that branch's.
  if (linksNewHostedReview(requested, worktree) && belongsToAnotherBranch(worktree, owner)) {
    return { pushTarget: undefined }
  }
  const currentReview = getHostedReviewPushTargetLookup(worktree)
  const nextReview = getHostedReviewPushTargetLookup({ ...worktree, ...requested })
  return worktree.pushTarget && currentReview && currentReview.key !== nextReview?.key
    ? { pushTarget: undefined }
    : {}
}
