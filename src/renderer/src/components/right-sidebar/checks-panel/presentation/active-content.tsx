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
import { openAnnotationLocation } from '@/components/editor/check-details/actions/check-annotation-open'
import { useTranslate } from '@/i18n/use-translate'
import type { ChecksPanelActiveContentModel } from './active-content-props'
import { PullRequestSidebarHeader } from './pull-request-sidebar-header'
import { PullRequestProperties } from './pull-request-properties'
import { PullRequestDescriptionSection } from './pull-request-description-section'
import { usePullRequestSidebarDetails } from '../review-data/use-pull-request-sidebar-details'
import { derivePullRequestSidebarDetailsState } from '../review-data/pull-request-sidebar-detail-state'
import { selectPullRequestAiActions } from '../../hosted-review/provider-actions/HostedReviewStateActions'
import type { HostedReviewActionModel } from '../../hosted-review/provider-actions/HostedReviewActions'
import { useHostedReviewAccess } from '../review-data/use-hosted-review-access'
import { PullRequestActionScope, PullRequestHeaderWithActions } from './pull-request-action-scope'
import { trackOnOk, usePullRequestActionTracker } from '../pull-request-sidebar-telemetry'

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
  const trackAction = usePullRequestActionTracker(model.activeReview?.provider)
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
  } = usePullRequestSidebarDetails(repo, githubPr, isPanelVisible, model.prFetchedAt)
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
  const aiBlocker = sourceControlAiActionsVisible
    ? selectPullRequestAiActions(
        activeConflictReview && {
          label: t('pullRequestSidebar.resolveConflicts', 'Resolve conflicts'),
          busy: isResolvingConflictsWithAI,
          disabled: isResolvingConflictsWithAI || Boolean(aiActionDisabledReason),
          disabledReason: aiActionDisabledReason,
          onClick: () => (
            trackAction('ai_resolve_conflicts', 'header'),
            void handleResolveConflictsWithAI()
          )
        },
        hasBrokenChecks && {
          label: t('pullRequestSidebar.fixChecks', 'Fix checks'),
          busy: isFixingChecksWithAI,
          disabled:
            isFixingChecksWithAI ||
            Boolean(fixChecksDisabledReason) ||
            (brokenCheckCount === 0 && !pipelineFailed),
          disabledReason: fixChecksDisabledReason,
          onClick: () => (trackAction('ai_fix_checks', 'header'), void handleFixChecksWithAI())
        },
        activeReview.reviewDecision === 'CHANGES_REQUESTED' &&
          unresolvedCommentGroups.length > 0 && {
            label: t('pullRequestSidebar.addressWithAgent', 'Resolve comments'),
            busy: false,
            disabled: Boolean(resolveCommentsWithAIDisabledReason),
            disabledReason: resolveCommentsWithAIDisabledReason,
            onClick: () => (
              trackAction('ai_resolve_comments', 'header'),
              handleResolveCommentsWithAI(unresolvedCommentGroups)
            )
          }
      )
    : null
  // The review carries it for every provider, so it shows before details load.
  const createdAt = activeReview.createdAt ?? details?.item.createdAt
  const activityPending =
    coldComments ||
    detailsLoading ||
    (coldChecks && (activeReview.status === 'pending' || activeReview.status === 'failure'))
  const renderTop = (actions: HostedReviewActionModel | null) => (
    <>
      {actions ? (
        <PullRequestHeaderWithActions
          {...{ model, actions, aiBlocker, hasPendingChecks, onBack, hideLinkActions }}
          hideDeleteWorkspace={hideDeleteWorkspace}
          access={access}
          titleInputRef={model.titleInputRef}
          author={details?.item.author}
          authorAvatarUrl={details?.item.authorAvatarUrl}
          {...{ createdAt, detailsLoading, coldComments }}
        />
      ) : (
        <PullRequestSidebarHeader
          {...{ model, onBack, hideLinkActions }}
          review={activeReview}
          titleInputRef={model.titleInputRef}
          author={details?.item.author}
          authorAvatarUrl={details?.item.authorAvatarUrl}
          {...{ createdAt, detailsLoading }}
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
        access={access.access}
        accessError={access.error}
        accessLoading={access.loading}
        onReloadAccess={() => {
          access.reload()
          reloadDetails()
        }}
        onLabelsSaved={(labels) => {
          trackAction('edit_labels', 'properties')
          access.setLabels(labels)
          access.reload()
        }}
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
        onBodySaved={(nextBody, nextImageUrls) => {
          trackAction('edit_description', 'description')
          setBody(nextBody, nextImageUrls)
        }}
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
        loadingSkeleton={activityPending}
        commentsDisabled={!canTargetPRComments}
        commentsDisabledReason={commentsDisabledReason}
        selectionContextKey={stateRequestKey}
        selectionClearRequest={commentsSelectionClearRequest}
        resolveCommentsWithAIDisabled={Boolean(resolveCommentsWithAIDisabledReason)}
        resolveCommentsWithAIDisabledReason={resolveCommentsWithAIDisabledReason}
        onAddComment={
          githubPr
            ? (body) =>
                trackOnOk(handleAddPRComment(body), () => trackAction('post_comment', 'activity'))
            : undefined
        }
        onResolveSelectedCommentsWithAI={
          sourceControlAiActionsVisible
            ? (groups) => (
                trackAction('ai_queue_comments_send', 'activity'),
                handleResolveCommentsWithAI(groups)
              )
            : undefined
        }
        onReply={
          githubPr
            ? (comment, body) =>
                trackOnOk(handleReplyToComment(comment, body), () =>
                  trackAction('reply_comment', 'activity')
                )
            : undefined
        }
        onResolve={
          githubPr || activeGitLabReview
            ? (id, resolve) => (
                trackAction(resolve ? 'resolve_thread' : 'unresolve_thread', 'activity'),
                handleResolve(id, resolve)
              )
            : undefined
        }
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
          t('auto.components.right.sidebar.ChecksPanel.7fad8509fe', 'Fix')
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
