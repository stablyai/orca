import { githubCreationImageUploadAddress } from '@/components/github/github-creation-image-upload-address'
import React from 'react'
import { Button } from '@/components/ui/button'
import { DetachedHeadBadge } from '@/components/source-control/DetachedHeadBadge'
import { PullRequestTargetRow } from '../../hosted-review/creation/PullRequestTargetRow'
import { CreateHostedReviewComposer } from '../../hosted-review/creation/CreateHostedReviewComposer'
import {
  getChecksPanelReviewState,
  checksPanelOperationLabel,
  shouldShowChecksPanelPublishBranchAction
} from './checks-panel-empty-state'
import { ChecksPanelBranchActionButtons } from './checks-panel-branch-action-buttons'
import { ChecksPanelEmptyNotice } from './checks-panel-empty-notice'
import {
  checksPanelEmptyRefreshInput,
  checksPanelEmptyReviewActions,
  checksPanelEmptyReviewStateInput
} from './checks-panel-empty-review-inputs'
import {
  ChecksPanelOpenReviewButton,
  ChecksPanelRetryButton
} from './checks-panel-recovery-buttons'
import { isRateLimitRefresh } from '../review-state/checks-panel-review-state-model'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { localizedHostedReviewCopy } from '@/i18n/hosted-review-localized-copy'
import { isGitHubPRSuppressed } from '../../../../../../shared/worktree/hosted-review/github-pr-suppression'
import { useNow } from '@/lib/window-activity/use-now'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { opensInForkParent } from '#shared/source-control/hosted-review/hosted-review-contracts'
import type { ChecksPanelGroups } from '../panel/panel-groups'

export function ChecksPanelEmptyContent({
  workspace,
  panel,
  refreshState,
  creation,
  gitStatus,
  review,
  eligibility,
  composer,
  manualRefresh,
  reviewActions,
  branchActions,
  createActions
}: Pick<
  ChecksPanelGroups,
  | 'workspace'
  | 'panel'
  | 'refreshState'
  | 'creation'
  | 'gitStatus'
  | 'review'
  | 'eligibility'
  | 'composer'
  | 'manualRefresh'
  | 'reviewActions'
  | 'branchActions'
  | 'createActions'
>): React.JSX.Element | null {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  // Tick only for GitHub retry timing; idle/folder composers must not rerender every second.
  const now = useNow(
    1000,
    review.prRefreshState?.nextAutoRetryAt !== undefined ||
      review.prRefreshState?.retryDisabledUntil !== undefined
  )
  const { activeWorktree, activeWorktreeId, branch, detachedHeadDisplay } = workspace
  const storeHead = useAppStoreKey('gitStatusHeadByWorktree', (heads) =>
    activeWorktreeId ? heads[activeWorktreeId] : undefined
  )
  const { panelContextKey } = panel
  const { emptyRefreshing, setEmptyRefreshing } = refreshState
  const { createPrError, isCreatingPr } = creation
  const { conflictOperation, gitStatusSnapshot, isPublishingBranch, isRemoteOperationActive } =
    gitStatus
  // The store learns of the first commit later than this panel's own status read.
  const snapshotHead =
    gitStatusSnapshot?.contextKey === panelContextKey
      ? gitStatusSnapshot.gitIdentity?.head
      : undefined
  const hasCommits = (snapshotHead ?? storeHead) !== '(initial)'
  const {
    activeReview,
    isFolder,
    linkedGitLabMR,
    linkedPR,
    linkedReviewNumber,
    prNumber,
    suppressedGitHubPR
  } = review
  const {
    createComposerOpen,
    createPrPushFirst,
    hostedReviewCreateProvider,
    hostedReviewCreation,
    publishActionHasUncommittedChanges,
    publishActionRemoteStatus,
    sourceControlAiActionsVisible
  } = eligibility
  const {
    handleCancelGeneratePullRequestFields,
    handleGeneratePullRequestFields,
    handlePrBaseChange,
    handlePrTitleChange,
    prAiGenerationEnabled,
    prBase,
    prBaseQuery,
    prBaseResults,
    prBaseSearchError,
    prBaseSearchPending,
    prBody,
    prDraft,
    prGenerateDisabled,
    prGenerateDisabledReason,
    prGenerateError,
    prGenerating,
    prRepoDefaultBaseRef,
    prStackedCreationSupported,
    prTitle,
    setPrBaseQuery,
    setPrBaseResults,
    setPrBody,
    setPrDraft,
    stackParentReview
  } = composer
  const { handleRefresh, manualRefreshError } = manualRefresh
  const { handleLinkSuppressedPullRequest } = reviewActions
  const {
    handlePublishBranch,
    handleSyncBranch,
    handlePullBranch,
    handleForcePushBranch,
    isPullingBranch,
    isForcePushingBranch,
    isSyncingBranch
  } = branchActions
  const { handleCreatePullRequest } = createActions
  if (!activeWorktree) {
    return (
      <ChecksPanelEmptyNotice
        title={t('auto.components.right.sidebar.ChecksPanel.a4ef4e0832', 'No workspace selected')}
        description={t(
          'auto.components.right.sidebar.ChecksPanel.b5dd73a105',
          'Select a workspace to view checks'
        )}
      />
    )
  }
  if (isFolder) {
    return (
      <ChecksPanelEmptyNotice
        title={t('auto.components.right.sidebar.ChecksPanel.976cefd02f', 'Checks unavailable')}
        description={t(
          'auto.components.right.sidebar.ChecksPanel.dda5924a40',
          'Checks require a Git branch and hosted review context'
        )}
      />
    )
  }

  const currentGitHubPRIsSuppressed =
    prNumber !== null && isGitHubPRSuppressed({ linkedPR, suppressedGitHubPR }, prNumber)
  if (!activeReview && linkedReviewNumber === null && currentGitHubPRIsSuppressed) {
    return (
      <ChecksPanelEmptyNotice
        title={t('checksPanel.unlinked.title', 'Pull request unlinked')}
        description={t(
          'checksPanel.unlinked.description',
          'PR #{{number}} is hidden for this workspace. Link it again to restore checks and review details.',
          { number: suppressedGitHubPR }
        )}
      >
        <Button size="xs" className="mt-3" onClick={handleLinkSuppressedPullRequest}>
          {t('checksPanel.unlinked.relink', 'Link PR #{{number}}', {
            number: suppressedGitHubPR
          })}
        </Button>
      </ChecksPanelEmptyNotice>
    )
  }

  if (!activeReview) {
    // Detached HEAD during Git operations does not mean the original branch lost its PR.
    const operationInProgress = conflictOperation !== 'unknown'
    const operationLabel = checksPanelOperationLabel(conflictOperation, t)
    const emptyReviewIsGitLab =
      linkedGitLabMR !== null || hostedReviewCreation?.provider === 'gitlab'
    const emptyReviewCopy = localizedHostedReviewCopy(emptyReviewIsGitLab ? 'gitlab' : 'github', t)
    const canPushCreate = hostedReviewCreation?.blockedReason === 'needs_push'
    const shouldPushBeforeCreateReview = createPrPushFirst || canPushCreate
    const canPublishBranch =
      isPublishingBranch ||
      (hasCommits &&
        !publishActionHasUncommittedChanges &&
        shouldShowChecksPanelPublishBranchAction({
          hostedReviewBlockedReason: hostedReviewCreation?.blockedReason,
          hasUpstream: publishActionRemoteStatus?.hasUpstream,
          hasCurrentBranch: Boolean(branch)
        }))
    const emptyRefreshInput = checksPanelEmptyRefreshInput({ creation, review, eligibility })
    const reviewState = getChecksPanelReviewState(
      checksPanelEmptyReviewStateInput(
        { workspace, panel, gitStatus, eligibility },
        {
          operationLabel,
          reviewCopy: emptyReviewCopy,
          refresh: emptyRefreshInput,
          pushTarget: activeWorktree.pushTarget
        }
      ),
      t
    )
    // Classified GitHub states carry the next step (sign in, or wait for the limit), so they win.
    const refreshFailure =
      emptyRefreshInput?.status === 'error' || isRateLimitRefresh(emptyRefreshInput)
        ? null
        : manualRefreshError
    const emptyStateCopy = refreshFailure
      ? {
          title: t('auto.components.status.bar.tooltip.e740f92596', 'Refresh failed'),
          description: refreshFailure
        }
      : !hasCommits && reviewState.workflowAction === 'publish_branch'
        ? {
            title: t(
              'auto.components.right.sidebar.SourceControl.compareUnbornHead',
              'This branch has no commits yet'
            ),
            description: null
          }
        : { title: reviewState.title, description: reviewState.description }
    const reviewStateAutoRetryText =
      reviewState.autoRetryAt !== undefined && reviewState.autoRetryAt > now
        ? t(
            'auto.components.right.sidebar.ChecksPanel.review.auto_retry',
            'Orca will retry at {{time}}.',
            { time: new Date(reviewState.autoRetryAt).toLocaleTimeString(intlLocale) }
          )
        : null
    const reviewRecoveryRetryDisabled =
      reviewState.retryDisabledUntil !== undefined && now < reviewState.retryDisabledUntil
    const actions = checksPanelEmptyReviewActions(reviewState, refreshFailure, canPublishBranch)
    return (
      <div className="px-4 py-6">
        {detachedHeadDisplay && (
          <div className="mb-3">
            <DetachedHeadBadge display={detachedHeadDisplay} side="bottom" />
          </div>
        )}
        <div className="text-sm font-medium text-foreground">{emptyStateCopy.title}</div>
        {emptyStateCopy.description ? (
          <div className="mt-1 text-xs text-muted-foreground">{emptyStateCopy.description}</div>
        ) : null}
        {!refreshFailure && reviewState.detail ? (
          <div className="mt-1 text-xs text-muted-foreground">{reviewState.detail}</div>
        ) : null}
        {!refreshFailure && reviewStateAutoRetryText ? (
          <div className="mt-1 text-xs text-muted-foreground">{reviewStateAutoRetryText}</div>
        ) : null}
        {!operationInProgress && createComposerOpen ? (
          <div className="mt-4 border-t border-border pt-3">
            <PullRequestTargetRow
              repo={workspace.repo}
              fork={eligibility.confirmedFork}
              disabled={isCreatingPr || prGenerating}
            />
            <CreateHostedReviewComposer
              key={panelContextKey}
              className="p-0"
              imageUploadPending={composer.prImageUploadPending}
              imageUpload={githubCreationImageUploadAddress(
                workspace.repo,
                workspace.activeWorktreePath,
                hostedReviewCreateProvider,
                composer.onPrImageUploadPending
              )}
              provider={hostedReviewCreateProvider}
              toForkParent={
                workspace.repo
                  ? opensInForkParent(eligibility.confirmedFork, workspace.repo)
                  : false
              }
              branch={branch}
              base={prBase}
              repoDefaultBase={prRepoDefaultBaseRef}
              setBase={handlePrBaseChange}
              title={prTitle}
              setTitle={handlePrTitleChange}
              body={prBody}
              setBody={setPrBody}
              draft={prDraft}
              setDraft={setPrDraft}
              stackedCreationSupported={prStackedCreationSupported}
              stackParentReview={stackParentReview}
              baseQuery={prBaseQuery}
              setBaseQuery={setPrBaseQuery}
              baseResults={prBaseResults}
              setBaseResults={setPrBaseResults}
              baseSearchPending={prBaseSearchPending}
              baseSearchError={prBaseSearchError}
              aiGenerationEnabled={sourceControlAiActionsVisible && prAiGenerationEnabled}
              generating={prGenerating}
              generateDisabled={prGenerateDisabled}
              generateDisabledReason={prGenerateDisabledReason}
              generateError={prGenerateError}
              createError={createPrError}
              isCreating={isCreatingPr}
              pushBeforeCreate={shouldPushBeforeCreateReview}
              primaryAction={{
                disabled: isCreatingPr || isPublishingBranch || isRemoteOperationActive,
                title: shouldPushBeforeCreateReview
                  ? t(
                      'auto.components.right.sidebar.ChecksPanel.98f4c37b33',
                      'Push & Create {{value0}}',
                      { value0: emptyReviewCopy.shortLabel }
                    )
                  : t('auto.components.right.sidebar.ChecksPanel.889cdfba04', 'Create {{value0}}', {
                      value0: emptyReviewCopy.shortLabel
                    })
              }}
              onGenerate={() => void handleGeneratePullRequestFields()}
              onCancelGenerate={handleCancelGeneratePullRequestFields}
              onPrimaryAction={(stacked) => void handleCreatePullRequest(stacked)}
            />
          </div>
        ) : null}
        {!operationInProgress && actions.showRow && (
          <div className="mt-3 flex flex-wrap gap-2">
            <ChecksPanelBranchActionButtons
              canPublishBranch={canPublishBranch}
              reviewShowSyncBranch={actions.showSyncBranch}
              reviewShowPullBranch={actions.showPullBranch}
              reviewShowForcePushBranch={actions.showForcePushBranch}
              isPublishingBranch={isPublishingBranch}
              isSyncingBranch={isSyncingBranch}
              isPullingBranch={isPullingBranch}
              isForcePushingBranch={isForcePushingBranch}
              isRemoteOperationActive={isRemoteOperationActive}
              onPublish={handlePublishBranch}
              onSync={handleSyncBranch}
              onPull={handlePullBranch}
              onForcePush={handleForcePushBranch}
            />
            {actions.showOpenReview && reviewState.openReviewUrl ? (
              <ChecksPanelOpenReviewButton
                url={reviewState.openReviewUrl}
                worktreeId={activeWorktreeId}
                disabled={isRemoteOperationActive}
              />
            ) : null}
            {actions.showRetryOrRefresh ? (
              <ChecksPanelRetryButton
                refreshing={emptyRefreshing}
                labelIsRefresh={actions.retryIsRefresh}
                disabled={
                  emptyRefreshing ||
                  isPublishingBranch ||
                  isRemoteOperationActive ||
                  reviewRecoveryRetryDisabled
                }
                onRetry={() => {
                  if (!activeWorktreeId) {
                    return
                  }
                  setEmptyRefreshing(true)
                  void handleRefresh().finally(() => setEmptyRefreshing(false))
                }}
              />
            ) : null}
          </div>
        )}
      </div>
    )
  }
  return null
}
