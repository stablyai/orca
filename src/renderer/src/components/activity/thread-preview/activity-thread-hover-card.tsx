import { useEffect } from 'react'
import type React from 'react'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { useOpenThroughExit } from '@/hooks/use-open-through-exit'
import { useWorktreeCardDetailsHoverControl } from '../../sidebar/workspace-card/details/worktree-card-details-hover-state'
import { useWorktreeCardFoundation } from '../../sidebar/workspace-card/controller/use-worktree-card-foundation'
import { useWorktreeCardReviewDetails } from '../../sidebar/workspace-card/details/use-worktree-card-review-details'
import { useWorktreeCardLifecycleEffects } from '../../sidebar/workspace-card/controller/use-worktree-card-lifecycle-effects'
import { useWorkspaceReferenceLinkActions } from '../../sidebar/workspace-card/review/use-workspace-reference-link-actions'
import { LinkActionPopover } from '@/components/link-actions/LinkActionPopover'
import type { ActivityThreadHoverCardFacts } from './activity-thread-hover-card-summary'
import { ActivityThreadHoverCardRoot } from './activity-thread-hover-card-root'
import type { AgentPaneThread } from '../threads/activity-thread-types'

const Content = lazyWithPreload(() => import('./ActivityThreadHoverCardContent'), {
  reloadKey: 'activity-thread-hover-card'
})

type ActivityThreadHoverCardProps = {
  thread: AgentPaneThread
  facts?: ActivityThreadHoverCardFacts
  children: React.ReactElement
  onJumpToWorkspace?: (thread: AgentPaneThread) => void
  canJumpToWorkspace?: boolean
  /** Keeps the preview closed, e.g. while the row's right-click menu covers it. */
  suppressed?: boolean
}

export function ActivityThreadHoverCard({
  thread,
  facts,
  children,
  onJumpToWorkspace,
  canJumpToWorkspace,
  suppressed = false
}: ActivityThreadHoverCardProps): React.JSX.Element {
  const detailsHoverControl = useWorktreeCardDetailsHoverControl()
  const open = detailsHoverControl.hoverOpen && !suppressed
  const contentMounted = useOpenThroughExit(open)
  const { closeHover } = detailsHoverControl
  useEffect(() => {
    if (suppressed) {
      closeHover()
    }
  }, [suppressed, closeHover])
  // The card opens well after the pointer reaches the row, so the chunk is ready by then.
  const trackPointer = (inside: boolean): void => {
    if (inside) {
      Content.preload()
    }
    detailsHoverControl.trackPointer(inside)
  }
  const { linkActionPopoverProps, onOpenLink, onAuxClickCapture } =
    useWorkspaceReferenceLinkActions(thread.worktree.id, detailsHoverControl)

  return (
    <ActivityThreadHoverCardRoot
      open={open}
      heldOpen={detailsHoverControl.detailMenuOpen}
      onOpenChange={detailsHoverControl.handleHoverOpenChange}
      enabled={!suppressed}
      onPointerInside={trackPointer}
      trigger={children}
    >
      <span className="contents" onClick={(event) => event.stopPropagation()}>
        <LinkActionPopover {...linkActionPopoverProps} />
      </span>
      {detailsHoverControl.detailsWanted && !suppressed ? (
        <WorkspaceDetailsReader worktree={thread.worktree} repo={thread.repo} />
      ) : null}
      {contentMounted ? (
        <Content.WithFallback
          fallback={null}
          thread={thread}
          facts={facts}
          onOpenLink={onOpenLink}
          onAuxClickCapture={onAuxClickCapture}
          detailsHoverControl={detailsHoverControl}
          onJumpToWorkspace={onJumpToWorkspace}
          canJumpToWorkspace={canJumpToWorkspace}
        />
      ) : null}
    </ActivityThreadHoverCardRoot>
  )
}

/** Loads the card's review and tasks. Mounted from just before the card opens until it closes, so
 *  opening joins the reads already under way. */
function WorkspaceDetailsReader({
  worktree,
  repo
}: Pick<AgentPaneThread, 'worktree' | 'repo'>): null {
  const foundation = useWorktreeCardFoundation({ worktree, repo: repo ?? undefined })
  const review = useWorktreeCardReviewDetails({
    worktree,
    repo: repo ?? undefined,
    hasProjectGroups: foundation.hasProjectGroups,
    cardProps: foundation.cardProps,
    newCardStyle: foundation.newCardStyle
  })

  useWorktreeCardLifecycleEffects({
    worktree,
    repo: repo ?? undefined,
    isFolder: review.isFolder,
    hostedReviewCacheKey: review.hostedReviewCacheKey,
    cachedBranchFallbackGitHubPRNumber: review.cachedBranchFallbackGitHubPRNumber,
    linkedGitLabMR: review.linkedGitLabMR,
    linkedBitbucketPR: review.linkedBitbucketPR,
    linkedAzureDevOpsPR: review.linkedAzureDevOpsPR,
    linkedGiteaPR: review.linkedGiteaPR,
    branch: review.branch,
    fetchHostedReviewForBranch: foundation.fetchHostedReviewForBranch,
    shouldRefreshHostedReview: false,
    newCardStyle: true,
    hoverDetailsOpen: true,
    showIssue: true,
    issueCacheKey: review.issueCacheKey,
    fetchIssue: foundation.fetchIssue,
    showLinearIssue: true,
    fetchLinearIssue: foundation.fetchLinearIssue,
    linearSourceContext: review.linearSourceContext,
    linearWorkspaceId: review.linearWorkspaceId
  })
  return null
}
