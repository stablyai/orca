import {
  forgeCredentialTarget,
  forgeOwnerHostIdForWorkspace
} from '@/runtime/source-control/forge/forge-credential-target'
import React, { useMemo } from 'react'
import { DetachedHeadBadge } from '@/components/source-control/DetachedHeadBadge'
import { GitHubPRStackMap } from '../../hosted-review/provider-actions/GitHubPRStackMap'
import { SourceControlAgentActionDialog } from '../../source-control/ai/SourceControlAgentActionDialog'
import {
  checksPanelReviewStableKey,
  clearPendingPRCommentAiAck
} from '../comments/pr-comments-ai-launch-ack'
import {
  getBrokenChecks,
  isBrokenCheck
} from '../../../../../../shared/source-control/checks/pr-checks-fix-prompt'
import { classifyCheckOutcome } from '../../../../../../shared/source-control/checks/provider-check-summary'
import {
  groupPRComments,
  isResolvedPRCommentGroup
} from '../../../../../../shared/source-control/review-comments/pr-comment-groups'
import { PullRequestActivitySection } from './pull-request-activity-section'
import { appStoreActions } from '@/store/actions'
import { buildConflictResolutionCommands } from './conflict-summary'
import { openAnnotationLocation } from '@/components/editor/check-details/actions/check-annotation-open'
import { useTranslate } from '@/i18n/use-translate'
import type { ChecksPanelActiveContentModel } from './active-content-props'
import { PullRequestSidebarHeader } from './pull-request-sidebar-header'
import { PullRequestProperties } from './pull-request-properties'
import { PullRequestDescriptionSection } from './pull-request-description-section'
import {
  copyText,
  usePullRequestSidebarDetails
} from '../review-data/use-pull-request-sidebar-details'
import { derivePullRequestSidebarDetailsState } from '../review-data/pull-request-sidebar-detail-state'
import {
  canRunAi,
  selectPullRequestAiActions
} from '../../hosted-review/provider-actions/HostedReviewStateActions'
import type { HostedReviewActionModel } from '../../hosted-review/provider-actions/HostedReviewActions'
import { useHostedReviewAccess } from '../review-data/use-hosted-review-access'
import { PullRequestStatusRow } from './pull-request-status-row'
import { PullRequestActionScope, PullRequestHeaderWithActions } from './pull-request-action-scope'

export function ChecksPanelActiveContent({
  model,
  refreshError,
  coldChecks,
  coldComments,
  commentsError,
  onBack,
  hideLinkActions,
  hideDeleteWorkspace
}: {
  model: ChecksPanelActiveContentModel
  refreshError: string | null
  coldChecks: boolean
  coldComments: boolean
  commentsError: string | null
  onBack?: () => void
  hideLinkActions?: boolean
  hideDeleteWorkspace?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const {
    activeConnectionId,
    activeConflictReview,
    activeGitLabReview,
    activeReview,
    activeSourceControlLaunchPlatform,
    activeWorktree,
    activeWorktreeId,
    agentComposerState,
    aiActionDisabledReason,
    fixChecksDisabledReason,
    canTargetPRComments,
    checks,
    checksLoaded,
    claimedCommentResolutionRef,
    commentResolutionLaunchAcceptedRef,
    comments,
    commentsLoaded,
    commentsDisabledReason,
    commentsLoading,
    commentsSelectionClearRequest,
    detachedHeadDisplay,
    gitLabPipelineCheck,
    handleAddPRComment,
    handleDeleteComment,
    handleEditComment,
    handleFixChecksWithAI,
    handleOpenStackPR,
    handleReplyToComment,
    handleResolve,
    handleResolveCommentsWithAI,
    handleResolveConflictsWithAI,
    handleSetReaction,
    isFixingChecksWithAI,
    isPanelVisible,
    isResolvingConflictsWithAI,
    manualRefreshError,
    pendingCommentResolutionRef,
    pr,
    repo,
    resolveCommentsWithAIDisabledReason,
    saveLaunchActionDefault,
    setAgentComposerState,
    setChecksPanelContentRef,
    sourceControlAiActionsVisible,
    stateRequestKey
  } = model

  const githubPr = activeReview?.provider === 'github' ? pr : null
  const {
    details,
    loading: detailsLoading,
    error: detailsError,
    reloadDetails,
    setBody
  } = usePullRequestSidebarDetails(repo, githubPr, isPanelVisible)
  const access = useHostedReviewAccess(repo, activeReview, pr?.prRepo, isPanelVisible)
  const detailStates = derivePullRequestSidebarDetailsState({
    isGitHub: Boolean(githubPr && repo),
    details,
    detailsLoading,
    detailsError,
    reviewDecision: activeReview?.reviewDecision,
    checks,
    gitLabPipelineCheck,
    checksLoaded,
    checksLoading: model.checksLoading,
    coldChecks,
    checksError: manualRefreshError ? null : model.checksError,
    commentsCount: comments.length,
    commentsLoaded,
    commentsLoading,
    coldComments,
    commentsError: manualRefreshError ? null : commentsError
  })
  const stableReviewKey = checksPanelReviewStableKey(stateRequestKey)
  const unresolvedCommentGroups = useMemo(
    () => groupPRComments(comments).filter((group) => !isResolvedPRCommentGroup(group)),
    [comments]
  )
  if (!activeReview) {
    return null
  }
  const pipelineFailed = gitLabPipelineCheck !== null && isBrokenCheck(gitLabPipelineCheck)
  const brokenCheckCount = getBrokenChecks(checks).length
  const hasBrokenChecks =
    pipelineFailed ||
    brokenCheckCount > 0 ||
    (checks.length === 0 && !checksLoaded && activeReview.status === 'failure')
  const hasPendingChecks =
    !hasBrokenChecks &&
    (checks.some((c) => classifyCheckOutcome(c) === 'pending') ||
      (checks.length === 0 && activeReview.status === 'pending'))
  const resolveWithAi = activeConflictReview
    ? {
        label: t('pullRequestSidebar.resolveWithAi', 'Resolve with AI'),
        busy: isResolvingConflictsWithAI,
        disabled: isResolvingConflictsWithAI || Boolean(aiActionDisabledReason),
        disabledReason: aiActionDisabledReason,
        onClick: () => void handleResolveConflictsWithAI()
      }
    : null
  const conflict = activeConflictReview
    ? {
        resolveWithAi: sourceControlAiActionsVisible ? resolveWithAi : null,
        syncing: model.isSyncingBranch,
        canSync: Boolean(activeWorktree?.path),
        onSyncBranch: () => void model.handleSyncBranch(),
        onCopyCommands: () =>
          copyText(
            buildConflictResolutionCommands(
              pr?.baseRefName ?? activeReview.baseRefName ?? 'main',
              activeConflictReview.conflictSummary?.localMergeState === 'clean'
            ),
            t('pullRequestSidebar.commandsCopied', 'Commands copied')
          ),
        onOpenSourceControl: () => appStoreActions.setRightSidebarTab('source-control')
      }
    : null
  const fixWithAi = hasBrokenChecks && {
    label: t('pullRequestSidebar.fixWithAi', 'Fix with AI'),
    busy: isFixingChecksWithAI,
    disabled:
      isFixingChecksWithAI ||
      Boolean(fixChecksDisabledReason) ||
      (brokenCheckCount === 0 && !pipelineFailed),
    disabledReason: fixChecksDisabledReason,
    onClick: () => void handleFixChecksWithAI()
  }
  const { primary: aiBlocker, secondaryFix } = sourceControlAiActionsVisible
    ? selectPullRequestAiActions(
        resolveWithAi,
        fixWithAi,
        activeReview.reviewDecision === 'CHANGES_REQUESTED' &&
          unresolvedCommentGroups.length > 0 && {
            label: t('pullRequestSidebar.addressWithAgent', 'Address with AI'),
            busy: false,
            disabled: Boolean(resolveCommentsWithAIDisabledReason),
            disabledReason: resolveCommentsWithAIDisabledReason,
            onClick: () => handleResolveCommentsWithAI(unresolvedCommentGroups)
          }
      )
    : { primary: null, secondaryFix: null }
  const renderTop = (actions: HostedReviewActionModel | null) => (
    <>
      {actions ? (
        <PullRequestHeaderWithActions
          {...{ model, actions, aiBlocker, hasPendingChecks, onBack, hideLinkActions, conflict }}
          hideDeleteWorkspace={hideDeleteWorkspace}
          titleInputRef={model.titleInputRef}
        />
      ) : (
        <PullRequestSidebarHeader
          {...{ model, onBack, hideLinkActions }}
          review={activeReview}
          titleInputRef={model.titleInputRef}
        />
      )}
      {(detachedHeadDisplay || (activeReview.provider === 'github' && pr?.stack)) && (
        <div className="space-y-2 border-t border-border px-4 py-2.5">
          {detachedHeadDisplay && <DetachedHeadBadge display={detachedHeadDisplay} side="bottom" />}
          {activeReview.provider === 'github' && pr?.stack ? (
            <GitHubPRStackMap
              stack={pr.stack}
              currentPRNumber={pr.number}
              onOpenPullRequest={handleOpenStackPR}
            />
          ) : null}
        </div>
      )}
      <div className="h-px bg-border" />
      <PullRequestProperties
        key={`props:${stableReviewKey}`}
        model={model}
        details={details}
        detailsLoading={detailsLoading}
        detailsError={detailsError}
        coldChecks={coldChecks}
        onReloadDetails={reloadDetails}
        fixChecksAction={
          // Conflicts own the header, so a runnable Fix with AI stays on the Checks row.
          conflict && sourceControlAiActionsVisible && canRunAi(fixWithAi)
            ? fixWithAi
            : secondaryFix
        }
        access={access.access}
        accessError={access.error}
        accessLoading={access.loading}
        onReloadAccess={() => {
          access.reload()
          reloadDetails()
        }}
        onLabelsSaved={(labels) => {
          access.setLabels(labels)
          access.reload()
        }}
        statusRow={
          <PullRequestStatusRow
            review={activeReview}
            actions={actions}
            access={access.access}
            accessError={access.error}
            onRetryAccess={access.reload}
          />
        }
      />
    </>
  )
  return (
    <div ref={setChecksPanelContentRef} className="@container flex-1 overflow-auto scrollbar-sleek">
      {refreshError && (
        <div
          role="alert"
          className="border-b border-border/50 bg-destructive/10 px-4 py-2 text-xs text-destructive"
        >
          {refreshError}
        </div>
      )}
      {activeWorktree && repo ? (
        <PullRequestActionScope key={`actions:${stableReviewKey}`} model={model}>
          {renderTop}
        </PullRequestActionScope>
      ) : (
        renderTop(null)
      )}
      <PullRequestDescriptionSection
        key={`desc:${stableReviewKey}`}
        repo={repo}
        pr={githubPr}
        descriptionState={detailStates.description}
        onRetry={reloadDetails}
        onBodySaved={setBody}
      />
      <PullRequestActivitySection
        key={`act:${stableReviewKey}`}
        review={activeReview}
        pr={githubPr}
        details={details}
        checks={checks}
        gitLabPipelineCheck={gitLabPipelineCheck}
        imageUploadAddress={
          githubPr && model.repo
            ? () => ({
                runtime: forgeCredentialTarget({
                  repoOwnerExecutionHostId: forgeOwnerHostIdForWorkspace(
                    model.repo!,
                    activeWorktree
                  )
                }),
                target: {
                  kind: 'repo',
                  repo: model.repo!.id,
                  source: 'origin',
                  ownerRepo: githubPr.prRepo ?? undefined
                }
              })
            : undefined
        }
        editImageUploadAddress={
          githubPr?.prRepo && model.repo
            ? () => ({
                runtime: forgeCredentialTarget({
                  repoOwnerExecutionHostId: forgeOwnerHostIdForWorkspace(
                    model.repo!,
                    activeWorktree
                  )
                }),
                target: { kind: 'slug', ...githubPr.prRepo!, wakeWslDistro: true }
              })
            : undefined
        }
        comments={comments}
        commentsError={manualRefreshError ? null : commentsError}
        commentsLoading={commentsLoading}
        commentsRead={commentsLoaded}
        loadingSkeleton={coldComments}
        commentsDisabled={!canTargetPRComments}
        commentsDisabledReason={commentsDisabledReason}
        selectionContextKey={stateRequestKey}
        selectionClearRequest={commentsSelectionClearRequest}
        resolveCommentsWithAIDisabled={Boolean(resolveCommentsWithAIDisabledReason)}
        resolveCommentsWithAIDisabledReason={resolveCommentsWithAIDisabledReason}
        onAddComment={githubPr ? handleAddPRComment : undefined}
        onResolveSelectedCommentsWithAI={
          sourceControlAiActionsVisible ? handleResolveCommentsWithAI : undefined
        }
        onReply={githubPr ? handleReplyToComment : undefined}
        onResolve={githubPr || activeGitLabReview ? handleResolve : undefined}
        onEditComment={githubPr ? handleEditComment : undefined}
        onDeleteComment={githubPr ? handleDeleteComment : undefined}
        onSetReaction={canTargetPRComments ? handleSetReaction : undefined}
        onOpenLocation={
          activeWorktree
            ? (path, line) =>
                openAnnotationLocation({
                  worktreeId: activeWorktree.id,
                  executionHostId: activeWorktree.hostId,
                  path,
                  line
                })
            : undefined
        }
      />
      <SourceControlAgentActionDialog
        open={sourceControlAiActionsVisible && agentComposerState !== null}
        onOpenChange={(open) => {
          if (!open) {
            setAgentComposerState(null)
            // Keep accepted-launch payloads; other closes must drop them so later actions cannot post stale replies.
            if (!commentResolutionLaunchAcceptedRef.current) {
              pendingCommentResolutionRef.current = null
              claimedCommentResolutionRef.current = null
              clearPendingPRCommentAiAck()
            }
          }
        }}
        actionId={agentComposerState?.actionId ?? 'fixChecks'}
        title={
          agentComposerState?.title ??
          t('auto.components.right.sidebar.ChecksPanel.7fad8509fe', 'Fix With AI')
        }
        description={agentComposerState?.description ?? ''}
        baseCommandInput={agentComposerState?.prompt ?? ''}
        worktreeId={activeWorktreeId}
        groupId={activeWorktreeId}
        connectionId={activeConnectionId}
        repoId={repo?.id ?? null}
        promptDelivery="submit-after-ready"
        launchPlatform={activeSourceControlLaunchPlatform}
        launchSource={agentComposerState?.launchSource ?? 'task_page'}
        onSaveAgentDefault={saveLaunchActionDefault}
        {...agentComposerState?.launchContext}
      />
    </div>
  )
}
