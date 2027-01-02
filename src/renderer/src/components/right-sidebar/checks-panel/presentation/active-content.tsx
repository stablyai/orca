import React, { useCallback } from 'react'
import type { PRComment } from '#shared/github/comments/comment-types'
import { Collapse } from '@/components/ui/collapse'
import { DetachedHeadBadge } from '@/components/source-control/DetachedHeadBadge'
import HostedReviewActions from '../../hosted-review/provider-actions/HostedReviewActions'
import { GitHubPRStackMap } from '../../hosted-review/provider-actions/GitHubPRStackMap'
import { ChecksPanelUpdatedAtMetadata } from './checks-panel-updated-at-metadata'
import { resolveChecksPanelHostedReviewModifierDestination } from '../review-actions/checks-panel-hosted-review-click-routing'
import {
  clearPendingPRCommentAiAck,
  resolvePRReviewReplyTarget
} from '../comments/pr-comments-ai-launch-ack'
import { getBrokenChecks, isBrokenCheck } from '#shared/source-control/checks/pr-checks-fix-prompt'
import { PRTriageStrip } from './triage-strip'
import { ConflictingFilesSection, MergeConflictNotice } from './conflict-summary'
import { ChecksList } from './checks-list'
import { PRCommentsList } from '../comments/comments-list'
import { openAnnotationLocation } from '@/components/editor/check-details/actions/check-annotation-open'
import { isDetailedChecksPanelReviewProvider } from '../review-state/checks-panel-review'
import { ChecksPanelAgentActionDialog } from './agent-action-dialog'
import { prCommentImageUploadAddresses } from '../comments/pr-comment-image-upload-addresses'
import { ChecksPanelReviewHeader } from './review-header'
import { AzureDevOpsActiveContent } from './azure-devops-active-content'
import { ChecksPanelReviewTitle } from './review-title'
import { SummaryOnlyHostedReviewChecks } from './summary-only-review-section'
import type { ChecksPanelGroups } from '../panel/panel-groups'

export function ChecksPanelActiveContent({
  workspace,
  checksRead,
  commentsRead,
  refreshState,
  agentLaunch,
  title,
  review,
  eligibility,
  activeRead,
  reviewData,
  manualRefresh,
  titleActions,
  commentResolution,
  commentActions,
  aiActions,
  reviewActions,
  refreshError,
  coldChecks,
  coldComments,
  commentsError
}: Pick<
  ChecksPanelGroups,
  | 'workspace'
  | 'checksRead'
  | 'commentsRead'
  | 'refreshState'
  | 'agentLaunch'
  | 'title'
  | 'review'
  | 'eligibility'
  | 'activeRead'
  | 'reviewData'
  | 'manualRefresh'
  | 'titleActions'
  | 'commentResolution'
  | 'commentActions'
  | 'aiActions'
  | 'reviewActions'
> & {
  refreshError: string | null
  coldChecks: boolean
  coldComments: boolean
  commentsError: string | null
}): React.JSX.Element | null {
  const {
    activeConnectionId,
    activeSourceControlLaunchPlatform,
    activeWorktree,
    activeWorktreeId,
    detachedHeadDisplay,
    repo,
    settings
  } = workspace
  const { checks, checksError, checksLoaded, checksLoading, gitLabPipelineCheck } = checksRead
  const { comments, commentsLoaded, commentsLoading, commentsSelectionClearRequest } = commentsRead
  const { conflictDetailsRefreshing, isRefreshing } = refreshState
  const {
    agentComposerState,
    claimedCommentResolutionRef,
    commentResolutionLaunchAcceptedRef,
    pendingCommentResolutionRef,
    saveLaunchActionDefault,
    setAgentComposerState
  } = agentLaunch
  const { editingTitle, titleDraft, titleInputRef, titleSaving, setTitleDraft } = title
  const {
    activeConflictReview,
    activeGitLabReview,
    activeReview,
    hostedReviewActionState,
    pr,
    setChecksPanelContentRef
  } = review
  const { sourceControlAiActionsVisible } = eligibility
  const { stateRequestKey } = activeRead
  const { getGitLabProjectRef, handleLoadCheckDetails } = reviewData
  const { handleRefresh, manualRefreshError } = manualRefresh
  const {
    handleCancelEdit,
    handleSaveTitle,
    handleStartEdit,
    handleTitleKeyDown,
    refreshHostedReviewAfterMutation
  } = titleActions
  const {
    aiActionDisabledReason,
    fixChecksDisabledReason,
    canTargetPRComments,
    commentsDisabledReason,
    handleResolve
  } = commentResolution
  const {
    handleAddPRComment,
    handleDeleteComment,
    handleEditComment,
    handleReplyToComment,
    handleSetReaction
  } = commentActions
  const handleReply = useCallback(
    (comment: PRComment, body: string) =>
      handleReplyToComment(resolvePRReviewReplyTarget(comments, comment), body),
    [comments, handleReplyToComment]
  )
  const {
    handleResolveCommentsWithAI,
    handleResolveConflictsWithAI,
    isResolvingConflictsWithAI,
    resolveCommentsWithAIDisabledReason
  } = aiActions
  const {
    canUnlinkReview,
    handleFixChecksWithAI,
    handleLinkAnotherReview,
    handleOpenPR,
    handleOpenStackPR,
    handleUnlinkReview,
    isFixingChecksWithAI
  } = reviewActions
  if (!activeReview) {
    return null
  }
  if (activeReview.provider === 'azure-devops') {
    return (
      <AzureDevOpsActiveContent
        workspace={workspace}
        review={review}
        reviewActions={reviewActions}
        manualRefresh={manualRefresh}
        refreshState={refreshState}
        activeRead={activeRead}
      />
    )
  }
  const isDetailedReviewProvider = isDetailedChecksPanelReviewProvider(activeReview.provider)
  const reviewShortLabel = activeReview.provider === 'gitlab' ? 'MR' : 'PR'
  // A failed GitLab parent leads even when its partial job list passes; failed jobs keep their Fix.
  const shouldShowReviewTriageStrip =
    activeConflictReview !== null ||
    (gitLabPipelineCheck !== null && isBrokenCheck(gitLabPipelineCheck)) ||
    getBrokenChecks(checks).length > 0
  const hostedReviewModifierHintDestination = resolveChecksPanelHostedReviewModifierDestination(
    settings,
    Boolean(activeWorktreeId)
  )
  const commentImageAddresses = prCommentImageUploadAddresses({
    pr,
    repo,
    worktree: activeWorktree
  })
  const closeAgentActionDialog = (): void => {
    setAgentComposerState(null)
    // Keep accepted-launch payloads; other closes must drop them so later actions cannot post stale replies.
    if (!commentResolutionLaunchAcceptedRef.current) {
      pendingCommentResolutionRef.current = null
      claimedCommentResolutionRef.current = null
      clearPendingPRCommentAiAck()
    }
  }
  const hasConflictingFiles =
    activeConflictReview?.mergeable === 'CONFLICTING' &&
    (activeConflictReview.conflictSummary?.files.length ?? 0) > 0
  const showMergeConflictNotice =
    activeConflictReview?.mergeable === 'CONFLICTING' && !hasConflictingFiles
  return (
    <div ref={setChecksPanelContentRef} className="flex-1 overflow-auto scrollbar-sleek">
      <Collapse open={Boolean(refreshError)}>
        {refreshError ? (
          <div
            role="alert"
            className="border-b border-border/50 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            {refreshError}
          </div>
        ) : null}
      </Collapse>
      <div className="px-3 py-3 border-b border-border space-y-2.5">
        <ChecksPanelReviewHeader
          review={activeReview}
          isRefreshing={isRefreshing}
          canUnlinkReview={canUnlinkReview}
          canLinkAnotherReview={isDetailedReviewProvider}
          modifierHintDestination={hostedReviewModifierHintDestination}
          onRefresh={() => void handleRefresh()}
          onOpenReview={handleOpenPR}
          onUnlinkReview={handleUnlinkReview}
          onLinkAnotherReview={handleLinkAnotherReview}
        />

        {detachedHeadDisplay && <DetachedHeadBadge display={detachedHeadDisplay} side="bottom" />}

        {activeReview.provider === 'github' && pr?.stack ? (
          <GitHubPRStackMap
            stack={pr.stack}
            currentPRNumber={pr.number}
            onOpenPullRequest={handleOpenStackPR}
          />
        ) : null}

        <ChecksPanelReviewTitle
          key={activeReview.url}
          title={activeReview.title}
          editable={isDetailedReviewProvider}
          editing={editingTitle}
          draft={titleDraft}
          saving={titleSaving}
          inputRef={titleInputRef}
          onStartEdit={handleStartEdit}
          onDraftChange={setTitleDraft}
          onKeyDown={handleTitleKeyDown}
          onSave={() => void handleSaveTitle()}
          onCancel={handleCancelEdit}
        />

        {activeReview.updatedAt && (
          <ChecksPanelUpdatedAtMetadata
            reviewShortLabel={reviewShortLabel}
            updatedAt={activeReview.updatedAt}
          />
        )}
        {activeReview && activeWorktree && repo && (
          <HostedReviewActions
            review={activeReview}
            githubPR={pr}
            repo={repo}
            worktree={activeWorktree}
            actionState={hostedReviewActionState}
            onRefreshReview={refreshHostedReviewAfterMutation}
          />
        )}
      </div>

      <Collapse
        open={
          isDetailedReviewProvider && shouldShowReviewTriageStrip && sourceControlAiActionsVisible
        }
      >
        <PRTriageStrip
          review={activeConflictReview ?? activeReview}
          reviewKind={reviewShortLabel}
          checks={checks}
          pipelineCheck={gitLabPipelineCheck}
          isResolvingConflictsWithAI={isResolvingConflictsWithAI}
          onResolveConflictsWithAI={() => void handleResolveConflictsWithAI()}
          resolveConflictsDisabled={Boolean(aiActionDisabledReason)}
          resolveConflictsDisabledReason={aiActionDisabledReason}
          isFixingChecksWithAI={isFixingChecksWithAI}
          onFixChecksWithAI={() => void handleFixChecksWithAI()}
          fixChecksDisabled={Boolean(fixChecksDisabledReason)}
          fixChecksDisabledReason={fixChecksDisabledReason}
        />
      </Collapse>
      <ChecksPanelConflictBanners
        activeConflictReview={activeConflictReview}
        hasConflictingFiles={hasConflictingFiles}
        showMergeConflictNotice={showMergeConflictNotice}
        isRefreshingConflictDetails={isRefreshing || conflictDetailsRefreshing}
      />
      {!isDetailedReviewProvider ? (
        <SummaryOnlyHostedReviewChecks review={activeReview} />
      ) : (
        <>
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
          <PRCommentsList
            {...commentImageAddresses}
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
            onReply={pr ? handleReply : undefined}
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
        </>
      )}
      <ChecksPanelAgentActionDialog
        open={sourceControlAiActionsVisible && agentComposerState !== null}
        action={agentComposerState}
        onClose={closeAgentActionDialog}
        worktreeId={activeWorktreeId}
        connectionId={activeConnectionId}
        repoId={repo?.id ?? null}
        launchPlatform={activeSourceControlLaunchPlatform}
        onSaveAgentDefault={saveLaunchActionDefault}
      />
    </div>
  )
}

function ChecksPanelConflictBanners({
  activeConflictReview,
  hasConflictingFiles,
  showMergeConflictNotice,
  isRefreshingConflictDetails
}: {
  activeConflictReview: React.ComponentProps<typeof ConflictingFilesSection>['pr'] | null
  hasConflictingFiles: boolean
  showMergeConflictNotice: boolean
  isRefreshingConflictDetails: boolean
}): React.JSX.Element {
  return (
    <>
      {/* The triage strip owns Resolve; these sections only provide conflict information. */}
      <Collapse open={hasConflictingFiles}>
        {activeConflictReview ? <ConflictingFilesSection pr={activeConflictReview} /> : null}
      </Collapse>
      <Collapse open={showMergeConflictNotice}>
        {activeConflictReview ? (
          <MergeConflictNotice
            pr={activeConflictReview}
            isRefreshingConflictDetails={isRefreshingConflictDetails}
          />
        ) : null}
      </Collapse>
    </>
  )
}
