import React from 'react'
import {
  useChecksPanelControllerState,
  type ChecksPanelHostTarget
} from './panel/use-checks-panel-controller-state'
import {
  usePinnedChecksPanelHostTarget,
  useSidebarChecksPanelHostTarget
} from '@/lib/source-control/review/pull-request-tab'
import { useChecksPanelContextState } from './review-state/use-checks-panel-context-state'
import { useChecksPanelReviewState } from './review-state/use-checks-panel-review-state'
import { useChecksPanelGeneration } from './review-actions/use-checks-panel-generation'
import { useChecksPanelComposerState } from './review-actions/use-checks-panel-composer-state'
import { useChecksPanelForegroundEffects } from './refresh/use-checks-panel-foreground-effects'
import { useChecksPanelGitStatusEffects } from './refresh/use-checks-panel-git-status-effects'
import { useChecksPanelConflictRefresh } from './refresh/use-checks-panel-conflict-refresh'
import { useChecksPanelPolling } from './refresh/use-checks-panel-polling'
import { useChecksPanelReviewData } from './review-data/use-checks-panel-review-data'
import { useChecksPanelManualRefresh } from './refresh/use-checks-panel-manual-refresh'
import { useChecksPanelEntryRefreshAndTitleActions } from './refresh/use-checks-panel-entry-refresh-and-title-actions'
import { useChecksPanelCommentResolution } from './comments/use-checks-panel-comment-resolution'
import { useChecksPanelCommentMutations } from './comments/use-checks-panel-comment-mutations'
import { useChecksPanelAiQueue } from './review-actions/use-checks-panel-ai-queue'
import { useChecksPanelAiAcknowledgement } from './review-actions/use-checks-panel-ai-acknowledgement'
import { useChecksPanelCheckAndReviewActions } from './review-actions/use-checks-panel-check-and-review-actions'
import { useChecksPanelBranchActions } from './review-actions/use-checks-panel-branch-actions'
import { useChecksPanelCreateReview } from './review-actions/use-checks-panel-create-review'
import { ChecksPanelEmptyContent } from './presentation/empty-content'
import { ChecksPanelActiveContent } from './presentation/active-content'
import { ChecksPanelLoadingAnnouncement } from './presentation/checks-panel-loading-announcement'
import { getChecksPanelRefreshErrorBannerLine } from '../hosted-review/provider-actions/github-refresh-error-copy'
import type { ChecksPanelGroups } from './panel/panel-groups'
import { useTranslate } from '@/i18n/use-translate'

export function useChecksPanelGroups(target: ChecksPanelHostTarget): ChecksPanelGroups {
  const state = useChecksPanelControllerState(target)
  const { workspace, panel, checksRead, commentsRead, refreshState, readTracking } = state
  const { creation, gitStatus, agentLaunch, title } = state
  const review = useChecksPanelContextState(state)
  const eligibility = useChecksPanelReviewState({ workspace, panel, creation, gitStatus, review })
  const generation = useChecksPanelGeneration({ workspace, creation, eligibility })
  const { composer, activeRead } = useChecksPanelComposerState({
    workspace,
    readTracking,
    creation,
    agentLaunch,
    review,
    eligibility,
    generation
  })
  useChecksPanelForegroundEffects({ workspace, panel, gitStatus })
  useChecksPanelGitStatusEffects({ workspace, panel, creation, gitStatus, review, eligibility })
  useChecksPanelConflictRefresh({ workspace, panel, refreshState, review, eligibility })
  const polling = useChecksPanelPolling({
    workspace,
    panel,
    checksRead,
    commentsRead,
    readTracking,
    review,
    eligibility,
    activeRead
  })
  const reviewData = useChecksPanelReviewData({
    workspace,
    panel,
    commentsRead,
    readTracking,
    review,
    eligibility,
    activeRead
  })
  const manualRefresh = useChecksPanelManualRefresh({
    workspace,
    panel,
    checksRead,
    commentsRead,
    refreshState,
    readTracking,
    creation,
    gitStatus,
    review,
    eligibility,
    activeRead,
    polling
  })
  const titleActions = useChecksPanelEntryRefreshAndTitleActions({
    workspace,
    panel,
    readTracking,
    title,
    review,
    eligibility,
    polling,
    reviewData
  })
  const commentResolution = useChecksPanelCommentResolution({
    workspace,
    commentsRead,
    readTracking,
    agentLaunch,
    review,
    eligibility
  })
  const commentActions = useChecksPanelCommentMutations({
    workspace,
    panel,
    commentsRead,
    review,
    activeRead,
    commentResolution
  })
  const acknowledgement = useChecksPanelAiAcknowledgement({
    commentsRead,
    readTracking,
    agentLaunch,
    polling,
    reviewData
  })
  const aiActions = useChecksPanelAiQueue({
    workspace,
    readTracking,
    agentLaunch,
    review,
    eligibility,
    activeRead,
    commentResolution,
    acknowledgement
  })
  const reviewActions = useChecksPanelCheckAndReviewActions({
    workspace,
    panel,
    checksRead,
    commentsRead,
    readTracking,
    review,
    eligibility,
    activeRead
  })
  const branchActions = useChecksPanelBranchActions({ workspace, gitStatus, review, eligibility })
  const createActions = useChecksPanelCreateReview({
    workspace,
    panel,
    creation,
    gitStatus,
    review,
    eligibility,
    composer,
    polling,
    reviewActions,
    branchActions
  })
  return {
    ...state,
    review,
    eligibility,
    generation,
    composer,
    activeRead,
    polling,
    reviewData,
    manualRefresh,
    titleActions,
    commentResolution,
    commentActions,
    acknowledgement,
    aiActions,
    reviewActions,
    branchActions,
    createActions
  }
}

export function ChecksPanelBody({ groups }: { groups: ChecksPanelGroups }): React.JSX.Element {
  const t = useTranslate()
  const { workspace, review, manualRefresh, panel, activeRead, checksRead, commentsRead } = groups
  const showActive = Boolean(workspace.activeWorktree && !review.isFolder && review.activeReview)
  // A classified GitHub failure says more than a manual one, so it wins; one banner either way.
  const refreshError =
    (review.activeReview?.provider === 'github' && review.prRefreshState?.status === 'error'
      ? getChecksPanelRefreshErrorBannerLine(review.prRefreshState.errorType, t)
      : null) ?? manualRefresh.manualRefreshError
  const canReadDetails = Boolean(workspace.repo && (review.prNumber || review.activeGitLabReview))
  const canShowLoading =
    showActive &&
    panel.isPanelVisible &&
    canReadDetails &&
    Boolean(activeRead.stateRequestKey) &&
    !refreshError
  const coldChecks =
    canShowLoading &&
    !checksRead.checksLoaded &&
    !checksRead.gitLabPipelineCheck &&
    !checksRead.checksError
  const commentsError =
    commentsRead.commentsError ??
    (commentsRead.commentsUnavailable && !commentsRead.commentsLoading
      ? t('checksPanel.commentsUnavailable', 'Could not load comments.')
      : null)
  const coldComments = canShowLoading && !commentsRead.commentsLoaded && !commentsError
  return (
    <>
      <ChecksPanelLoadingAnnouncement
        loading={coldChecks || coldComments}
        reviewKey={activeRead.stateRequestKey}
      />
      {showActive ? (
        <ChecksPanelActiveContent
          workspace={workspace}
          checksRead={checksRead}
          commentsRead={commentsRead}
          refreshState={groups.refreshState}
          agentLaunch={groups.agentLaunch}
          title={groups.title}
          review={review}
          eligibility={groups.eligibility}
          activeRead={activeRead}
          reviewData={groups.reviewData}
          manualRefresh={manualRefresh}
          titleActions={groups.titleActions}
          commentResolution={groups.commentResolution}
          commentActions={groups.commentActions}
          aiActions={groups.aiActions}
          reviewActions={groups.reviewActions}
          refreshError={refreshError}
          coldChecks={coldChecks}
          coldComments={coldComments}
          commentsError={commentsError}
        />
      ) : (
        <ChecksPanelEmptyContent
          workspace={workspace}
          panel={panel}
          refreshState={groups.refreshState}
          creation={groups.creation}
          gitStatus={groups.gitStatus}
          review={review}
          eligibility={groups.eligibility}
          composer={groups.composer}
          manualRefresh={manualRefresh}
          reviewActions={groups.reviewActions}
          branchActions={groups.branchActions}
          createActions={groups.createActions}
        />
      )}
    </>
  )
}

export function PullRequestTab({
  worktreeId,
  isVisible
}: {
  worktreeId: string
  isVisible: boolean
}): React.JSX.Element {
  const target = usePinnedChecksPanelHostTarget({ worktreeId, hostVisible: isVisible })
  const groups = useChecksPanelGroups(target)
  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-background">
      <div className="mx-auto flex min-h-0 w-full max-w-[760px] flex-1 flex-col">
        <ChecksPanelBody groups={groups} />
      </div>
    </div>
  )
}

export default function ChecksPanel(): React.JSX.Element {
  const target = useSidebarChecksPanelHostTarget()
  const groups = useChecksPanelGroups(target)
  return <ChecksPanelBody groups={groups} />
}
