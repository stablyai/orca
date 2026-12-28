import { githubCreationImageUploadAddress } from '@/components/github/github-creation-image-upload-address'
import React from 'react'
import { Button } from '@/components/ui/button'
import { DetachedHeadBadge } from '@/components/source-control/DetachedHeadBadge'
import { PullRequestCreateForm } from '../../hosted-review/creation/pull-request-create-form'
import { PullRequestPageSkeleton } from './pull-request-page-skeleton'
import { appStoreActions } from '@/store/actions'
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
import type { ChecksPanelGroups } from '../panel/panel-groups'

function openProviderIntegrations(): void {
  appStoreActions.openSettingsPage()
  appStoreActions.openSettingsTarget({ pane: 'integrations', repoId: null })
}

/** The create form over the panel's own draft, with why Create is held back right now. */
function ChecksPanelCreateForm({
  workspace,
  panel,
  creation,
  gitStatus,
  eligibility,
  composer,
  createActions,
  reviewLabel,
  refreshFailure,
  refreshing,
  onRefresh
}: Pick<
  ChecksPanelGroups,
  'workspace' | 'panel' | 'creation' | 'gitStatus' | 'eligibility' | 'composer' | 'createActions'
> & {
  reviewLabel: string
  refreshFailure: string | null
  refreshing: boolean
  onRefresh: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { createPrError, isCreatingPr } = creation
  const { confirmedReadiness, eligibilityPending, hostedReviewCreateProvider, pushBeforeCreate } =
    eligibility
  let createBlockedReason: string | undefined
  if (composer.prImageUploadPending) {
    createBlockedReason = t(
      'github.waitForImageUploads',
      'Wait for images to finish uploading, then retry Create PR.'
    )
  } else if (gitStatus.isPublishingBranch || gitStatus.isRemoteOperationActive) {
    createBlockedReason = t(
      'auto.components.right.sidebar.source.control.primary.action.b8e4f2a901',
      'Wait for the remote operation to finish.'
    )
  } else if (!confirmedReadiness.confirmed) {
    createBlockedReason = eligibilityPending
      ? t(
          'auto.components.right.sidebar.checks.panel.review.git_loading.title',
          'Checking branch status'
        )
      : t(
          'auto.components.right.sidebar.checks.panel.review.unknown.body',
          'Orca has not confirmed the {{reviewLabel}} status for this branch. Retry to check again.',
          { reviewLabel }
        )
  }
  // Without Refresh, a check that failed or expired would leave Create disabled for good.
  const canRefresh =
    !pushBeforeCreate || (!confirmedReadiness.confirmed && !eligibilityPending && !isCreatingPr)
  return (
    <div className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek">
      <PullRequestCreateForm
        key={panel.panelContextKey}
        imageUploadPending={composer.prImageUploadPending}
        imageUpload={githubCreationImageUploadAddress(
          workspace.repo,
          workspace.activeWorktreePath,
          hostedReviewCreateProvider,
          composer.onPrImageUploadPending
        )}
        provider={hostedReviewCreateProvider}
        branch={workspace.branch}
        base={composer.prBase}
        repoDefaultBase={composer.prRepoDefaultBaseRef}
        setBase={composer.handlePrBaseChange}
        title={composer.prTitle}
        setTitle={composer.handlePrTitleChange}
        body={composer.prBody}
        setBody={composer.setPrBody}
        draft={composer.prDraft}
        setDraft={composer.setPrDraft}
        stackedCreationSupported={composer.prStackedCreationSupported}
        stackParentReview={composer.stackParentReview}
        baseQuery={composer.prBaseQuery}
        setBaseQuery={composer.setPrBaseQuery}
        baseResults={composer.prBaseResults}
        setBaseResults={composer.setPrBaseResults}
        baseSearchPending={composer.prBaseSearchPending}
        baseSearchError={composer.prBaseSearchError}
        aiGenerationEnabled={
          eligibility.sourceControlAiActionsVisible && composer.prAiGenerationEnabled
        }
        generating={composer.prGenerating}
        generateDisabled={composer.prGenerateDisabled}
        generateDisabledReason={composer.prGenerateDisabledReason}
        generateError={composer.prGenerateError}
        createError={createPrError ?? refreshFailure}
        isCreating={isCreatingPr}
        pushBeforeCreate={pushBeforeCreate}
        createBlocked={createBlockedReason !== undefined}
        createBlockedReason={createBlockedReason}
        refreshing={refreshing}
        onRefresh={canRefresh ? onRefresh : undefined}
        onGenerate={() => void composer.handleGeneratePullRequestFields()}
        onCancelGenerate={composer.handleCancelGeneratePullRequestFields}
        onCreate={(stacked) => void createActions.handleCreatePullRequest(stacked)}
      />
    </div>
  )
}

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
  const { emptyRefreshing, setEmptyRefreshing } = refreshState
  const { conflictOperation, isPublishingBranch, isRemoteOperationActive } = gitStatus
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
    createFormOpen,
    eligibilityPending,
    hostedReviewCreateProvider,
    hostedReviewCreateCopy,
    hostedReviewCreation,
    publishActionHasUncommittedChanges,
    publishActionRemoteStatus
  } = eligibility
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
        <Button size="sidebar-action" onClick={handleLinkSuppressedPullRequest}>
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
    const canPublishBranch =
      isPublishingBranch ||
      (!publishActionHasUncommittedChanges &&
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
    const refreshEmpty = (): void => {
      if (!activeWorktreeId) {
        return
      }
      setEmptyRefreshing(true)
      void handleRefresh().finally(() => {
        setEmptyRefreshing(false)
      })
    }
    if (!operationInProgress && createFormOpen) {
      return (
        <ChecksPanelCreateForm
          {...{ workspace, panel, creation, gitStatus, eligibility, composer, createActions }}
          reviewLabel={emptyReviewCopy.reviewLabel}
          refreshFailure={refreshFailure}
          refreshing={emptyRefreshing}
          onRefresh={refreshEmpty}
        />
      )
    }
    if (reviewState.loading && !refreshFailure) {
      return <PullRequestPageSkeleton label={reviewState.title} />
    }
    const emptyStateCopy = refreshFailure
      ? {
          title: t('auto.components.status.bar.tooltip.e740f92596', 'Refresh failed'),
          description: refreshFailure
        }
      : { title: reviewState.title, description: reviewState.description }
    const kind = refreshFailure ? undefined : reviewState.kind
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
    const showPublish = canPublishBranch && reviewState.kind === undefined && !eligibilityPending
    const actions = checksPanelEmptyReviewActions(reviewState, refreshFailure, showPublish)
    return (
      <ChecksPanelEmptyNotice
        kind={kind}
        provider={hostedReviewCreateProvider}
        badge={
          detachedHeadDisplay ? (
            <DetachedHeadBadge display={detachedHeadDisplay} side="bottom" />
          ) : undefined
        }
        title={emptyStateCopy.title}
        description={
          <>
            <p>{emptyStateCopy.description}</p>
            {!refreshFailure && reviewState.detail ? <p>{reviewState.detail}</p> : null}
            {!refreshFailure && reviewStateAutoRetryText ? <p>{reviewStateAutoRetryText}</p> : null}
          </>
        }
      >
        {!operationInProgress && actions.showRow ? (
          <>
            {kind === 'not_connected' ? (
              <Button size="sidebar-action" onClick={openProviderIntegrations}>
                {t(
                  'auto.components.right.sidebar.checks.panel.review.auth_required.title',
                  'Connect {{provider}}',
                  { provider: hostedReviewCreateCopy.providerName }
                )}
              </Button>
            ) : null}
            <ChecksPanelBranchActionButtons
              canPublishBranch={showPublish}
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
                onRetry={refreshEmpty}
              />
            ) : null}
          </>
        ) : null}
      </ChecksPanelEmptyNotice>
    )
  }
  return null
}
