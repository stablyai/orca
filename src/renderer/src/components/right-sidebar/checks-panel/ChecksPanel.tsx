import { hostedReviewRefreshIdentity } from '@/store/slices/hosted-review/hosted-review-refresh-guard'
import { refreshHostedReviewCard } from '@/store/slices/hosted-review/hosted-review-card-refresh'
import { BitbucketChecks } from './presentation/bitbucket-checks'
import { forgeOwnerHostIdForWorkspace } from '@/runtime/source-control/forge/forge-credential-target'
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
import { useTranslate } from '@/i18n/use-translate'

export function useChecksPanelModel(target: ChecksPanelHostTarget) {
  const baseModel = useChecksPanelControllerState(target)
  const contextModel = Object.assign(baseModel, useChecksPanelContextState(baseModel))
  const reviewModel = Object.assign(contextModel, useChecksPanelReviewState(contextModel))
  const generationModel = Object.assign(reviewModel, useChecksPanelGeneration(reviewModel))
  const composerModel = Object.assign(generationModel, useChecksPanelComposerState(generationModel))
  useChecksPanelForegroundEffects(composerModel)
  useChecksPanelGitStatusEffects(composerModel)
  useChecksPanelConflictRefresh(composerModel)
  const pollingModel = Object.assign(composerModel, useChecksPanelPolling(composerModel))
  const dataModel = Object.assign(pollingModel, useChecksPanelReviewData(pollingModel))
  const refreshModel = Object.assign(dataModel, useChecksPanelManualRefresh(dataModel))
  const entryModel = Object.assign(
    refreshModel,
    useChecksPanelEntryRefreshAndTitleActions(refreshModel)
  )
  const resolutionModel = Object.assign(entryModel, useChecksPanelCommentResolution(entryModel))
  const mutationModel = Object.assign(
    resolutionModel,
    useChecksPanelCommentMutations(resolutionModel)
  )
  const acknowledgementModel = Object.assign(
    mutationModel,
    useChecksPanelAiAcknowledgement(mutationModel)
  )
  const queueModel = Object.assign(
    acknowledgementModel,
    useChecksPanelAiQueue(acknowledgementModel)
  )
  const reviewActionsModel = Object.assign(
    queueModel,
    useChecksPanelCheckAndReviewActions(queueModel)
  )
  const branchActionsModel = Object.assign(
    reviewActionsModel,
    useChecksPanelBranchActions(reviewActionsModel)
  )
  return Object.assign(branchActionsModel, useChecksPanelCreateReview(branchActionsModel))
}

export type ChecksPanelModel = ReturnType<typeof useChecksPanelModel>

export function ChecksPanelBody({ model }: { model: ChecksPanelModel }): React.JSX.Element {
  const t = useTranslate()
  const showActive = Boolean(model.activeWorktree && !model.isFolder && model.activeReview)
  // A classified GitHub failure says more than a manual one, so it wins; one banner either way.
  const refreshError =
    (model.activeReview?.provider === 'github' && model.prRefreshState?.status === 'error'
      ? getChecksPanelRefreshErrorBannerLine(model.prRefreshState.errorType, t)
      : null) ?? model.manualRefreshError
  const canReadDetails = Boolean(model.repo && (model.prNumber || model.activeGitLabReview))
  const canShowLoading =
    showActive &&
    model.isPanelVisible &&
    canReadDetails &&
    Boolean(model.stateRequestKey) &&
    !refreshError
  const coldChecks =
    canShowLoading && !model.checksLoaded && !model.gitLabPipelineCheck && !model.checksError
  const commentsError =
    model.commentsError ??
    (model.commentsUnavailable && !model.commentsLoading
      ? t('checksPanel.commentsUnavailable', 'Could not load comments.')
      : null)
  const coldComments = canShowLoading && !model.commentsLoaded && !commentsError
  const bitbucketReview = model.activeReview?.provider === 'bitbucket' ? model.activeReview : null
  if (showActive && bitbucketReview) {
    return (
      <BitbucketChecks
        key={`${model.hostedReviewCacheKey}::${hostedReviewRefreshIdentity(bitbucketReview)}`}
        providerReadGeneration={model.hostedReviewProviderReadGeneration}
        worktreeId={model.activeWorktreeId}
        review={bitbucketReview}
        onRefresh={async () => {
          if (!model.repo || !model.branch) {
            return
          }
          await refreshHostedReviewCard(model.fetchHostedReviewForBranch, {
            repoPath: model.repo.path,
            branch: model.branch,
            userRefresh: true,
            repoId: model.repo.id,
            repoOwnerExecutionHostId: forgeOwnerHostIdForWorkspace(
              model.repo,
              model.activeWorktree
            ),
            linkedBitbucketPR: bitbucketReview.number,
            expectedReview: bitbucketReview,
            currentHeadOid: model.activeWorktree?.head ?? null
          })
        }}
      />
    )
  }
  return (
    <>
      <ChecksPanelLoadingAnnouncement
        loading={coldChecks || coldComments}
        reviewKey={model.stateRequestKey}
      />
      {showActive ? (
        <ChecksPanelActiveContent
          model={model}
          refreshError={refreshError}
          coldChecks={coldChecks}
          coldComments={coldComments}
          commentsError={commentsError}
        />
      ) : (
        <ChecksPanelEmptyContent model={model} />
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
  const model = useChecksPanelModel(target)
  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-background">
      <div className="mx-auto flex min-h-0 w-full max-w-[760px] flex-1 flex-col">
        <ChecksPanelBody model={model} />
      </div>
    </div>
  )
}

export default function ChecksPanel(): React.JSX.Element {
  const target = useSidebarChecksPanelHostTarget()
  const model = useChecksPanelModel(target)
  return <ChecksPanelBody model={model} />
}
