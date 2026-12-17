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
import { ConflictingFilesSection, MergeConflictNotice } from './conflict-summary'
import { ChecksList } from './checks-list'
import { PRCommentsList } from '../comments/comments-list'
import { openAnnotationLocation } from '@/components/editor/check-details/actions/check-annotation-open'
import { useTranslate } from '@/i18n/use-translate'
import type { ChecksPanelActiveContentModel } from './active-content-props'
import { PullRequestSidebarHeader } from './pull-request-sidebar-header'
import { PullRequestDescriptionSection } from './pull-request-description-section'
import { usePullRequestSidebarDetails } from '../review-data/use-pull-request-sidebar-details'
import { selectPullRequestAiActions } from '../../hosted-review/provider-actions/HostedReviewStateActions'
import {
  PullRequestPrimaryActionRow,
  useHostedReviewActionModel,
  type PullRequestPrimaryAiAction
} from '../../hosted-review/provider-actions/HostedReviewActions'

function PullRequestHeaderWithActions({
  model,
  titleInputRef,
  author,
  authorAvatarUrl,
  aiBlocker,
  hasPendingChecks,
  onBack,
  hideLinkActions,
  hideDeleteWorkspace
}: {
  model: Omit<ChecksPanelActiveContentModel, 'titleInputRef'>
  titleInputRef: React.RefObject<HTMLInputElement | null>
  author?: string | null
  authorAvatarUrl?: string | null
  aiBlocker: PullRequestPrimaryAiAction | null
  hasPendingChecks: boolean
  onBack?: () => void
  hideLinkActions?: boolean
  hideDeleteWorkspace?: boolean
}) {
  const review = model.activeReview!
  const worktree = model.activeWorktree!
  const actions = useHostedReviewActionModel({
    review,
    githubPR: model.pr,
    repo: model.repo!,
    worktree,
    onRefreshReview: model.refreshHostedReviewAfterMutation
  })
  return (
    <PullRequestSidebarHeader
      {...{ review, model, titleInputRef, author, authorAvatarUrl, onBack, hideLinkActions }}
      isClosingReview={actions.stateUpdating !== null || actions.merging || actions.readying}
      onCloseReview={() => void actions.handleCloseReview()}
    >
      <PullRequestPrimaryActionRow
        {...{ review, worktree, actions, aiBlocker, hasPendingChecks, hideDeleteWorkspace }}
      />
    </PullRequestSidebarHeader>
  )
}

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
    checksError,
    checksLoaded,
    checksLoading,
    claimedCommentResolutionRef,
    commentResolutionLaunchAcceptedRef,
    comments,
    commentsLoaded,
    commentsDisabledReason,
    commentsLoading,
    commentsSelectionClearRequest,
    conflictDetailsRefreshing,
    detachedHeadDisplay,
    getGitLabProjectRef,
    gitLabPipelineCheck,
    handleAddPRComment,
    handleDeleteComment,
    handleEditComment,
    handleFixChecksWithAI,
    handleLoadCheckDetails,
    handleOpenStackPR,
    handleReplyToComment,
    handleResolve,
    handleResolveCommentsWithAI,
    handleResolveConflictsWithAI,
    handleSetReaction,
    isFixingChecksWithAI,
    isPanelVisible,
    isRefreshing,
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
    setBody
  } = usePullRequestSidebarDetails(repo, githubPr, isPanelVisible)
  const stableReviewKey = checksPanelReviewStableKey(stateRequestKey)
  const unresolvedCommentGroups = useMemo(
    () => groupPRComments(comments).filter((group) => !isResolvedPRCommentGroup(group)),
    [comments]
  )
  if (!activeReview) {
    return null
  }
  const reviewShortLabel = activeReview.provider === 'gitlab' ? 'MR' : 'PR'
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
          label: t('pullRequestSidebar.resolveConflictsWithAi', 'Resolve conflicts with AI'),
          busy: isResolvingConflictsWithAI,
          disabled: isResolvingConflictsWithAI || Boolean(aiActionDisabledReason),
          disabledReason: aiActionDisabledReason,
          onClick: () => void handleResolveConflictsWithAI()
        },
        hasBrokenChecks && {
          label: t('pullRequestSidebar.fixChecksWithAi', 'Fix checks with AI'),
          busy: isFixingChecksWithAI,
          disabled:
            isFixingChecksWithAI ||
            Boolean(fixChecksDisabledReason) ||
            (brokenCheckCount === 0 && !pipelineFailed),
          disabledReason: fixChecksDisabledReason,
          onClick: () => void handleFixChecksWithAI()
        },
        activeReview.reviewDecision === 'CHANGES_REQUESTED' &&
          unresolvedCommentGroups.length > 0 && {
            label: t('pullRequestSidebar.addressWithAgent', 'Address with agent'),
            busy: false,
            disabled: Boolean(resolveCommentsWithAIDisabledReason),
            disabledReason: resolveCommentsWithAIDisabledReason,
            onClick: () => handleResolveCommentsWithAI(unresolvedCommentGroups)
          }
      )
    : null
  return (
    <div ref={setChecksPanelContentRef} className="flex-1 overflow-auto scrollbar-sleek">
      {refreshError && (
        <div
          role="alert"
          className="border-b border-border/50 bg-destructive/10 px-4 py-2 text-xs text-destructive"
        >
          {refreshError}
        </div>
      )}
      {activeWorktree && repo ? (
        <PullRequestHeaderWithActions
          {...{ model, aiBlocker, hasPendingChecks, onBack, hideLinkActions, hideDeleteWorkspace }}
          titleInputRef={model.titleInputRef}
          author={details?.item.author}
          authorAvatarUrl={details?.item.authorAvatarUrl}
        />
      ) : (
        <PullRequestSidebarHeader
          {...{ model, onBack, hideLinkActions }}
          review={activeReview}
          titleInputRef={model.titleInputRef}
          author={details?.item.author}
          authorAvatarUrl={details?.item.authorAvatarUrl}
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
      {activeConflictReview && (
        <>
          <ConflictingFilesSection pr={activeConflictReview} />
          <MergeConflictNotice
            pr={activeConflictReview}
            isRefreshingConflictDetails={isRefreshing || conflictDetailsRefreshing}
          />
        </>
      )}
      {/* Conflicts can prevent checks running; do not claim no checks are configured before resolving them. */}
      {(!activeConflictReview ||
        checks.length > 0 ||
        gitLabPipelineCheck ||
        coldChecks ||
        (checksError && !manualRefreshError)) && (
        <ChecksList
          checks={checks}
          pipelineCheck={gitLabPipelineCheck}
          checksError={manualRefreshError ? null : checksError}
          checksLoading={checksLoading}
          loadingSkeleton={coldChecks}
          checksRead={checksLoaded}
          checkDetailsContextKey={stateRequestKey}
          onLoadCheckDetails={handleLoadCheckDetails}
          githubRepository={pr?.prRepo ?? null}
          getGitLabProjectRef={getGitLabProjectRef}
        />
      )}
      <PullRequestDescriptionSection
        key={`desc:${stableReviewKey}`}
        repo={repo}
        pr={githubPr}
        body={details ? details.body : null}
        bodyImageUrls={details?.bodyImageUrls}
        loading={detailsLoading}
        onBodySaved={setBody}
      />
      <PRCommentsList
        imageUploadAddress={
          pr && model.repo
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
                  ownerRepo: pr.prRepo ?? undefined
                }
              })
            : undefined
        }
        editImageUploadAddress={
          pr?.prRepo && model.repo
            ? () => ({
                runtime: forgeCredentialTarget({
                  repoOwnerExecutionHostId: forgeOwnerHostIdForWorkspace(
                    model.repo!,
                    activeWorktree
                  )
                }),
                target: { kind: 'slug', ...pr.prRepo!, wakeWslDistro: true }
              })
            : undefined
        }
        comments={comments}
        commentsError={manualRefreshError ? null : commentsError}
        commentsLoading={commentsLoading}
        loadingSkeleton={coldComments}
        commentsRead={commentsLoaded}
        reviewKind={reviewShortLabel}
        commentsDisabled={!canTargetPRComments}
        commentsDisabledReason={commentsDisabledReason}
        selectionContextKey={stateRequestKey}
        selectionClearRequest={commentsSelectionClearRequest}
        resolveCommentsWithAIDisabled={Boolean(resolveCommentsWithAIDisabledReason)}
        resolveCommentsWithAIDisabledReason={resolveCommentsWithAIDisabledReason}
        onAddComment={pr ? handleAddPRComment : undefined}
        onResolveSelectedCommentsWithAI={
          sourceControlAiActionsVisible ? handleResolveCommentsWithAI : undefined
        }
        onReply={pr ? handleReplyToComment : undefined}
        onResolve={pr || activeGitLabReview ? handleResolve : undefined}
        onEditComment={pr ? handleEditComment : undefined}
        onDeleteComment={pr ? handleDeleteComment : undefined}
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
