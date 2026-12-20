import {
  forgeCredentialTarget,
  forgeOwnerHostIdForWorkspace
} from '@/runtime/source-control/forge/forge-credential-target'
import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import React from 'react'
import { Check, LoaderCircle, Pencil, X } from 'lucide-react'
import { DetachedHeadBadge } from '@/components/source-control/DetachedHeadBadge'
import HostedReviewActions from '../../hosted-review/provider-actions/HostedReviewActions'
import { GitHubPRStackMap } from '../../hosted-review/provider-actions/GitHubPRStackMap'
import { SourceControlAgentActionDialog } from '../../source-control/ai/SourceControlAgentActionDialog'
import { ChecksPanelUpdatedAtMetadata } from './checks-panel-updated-at-metadata'
import { resolveChecksPanelHostedReviewModifierDestination } from '../review-actions/checks-panel-hosted-review-click-routing'
import { clearPendingPRCommentAiAck } from '../comments/pr-comments-ai-launch-ack'
import {
  getBrokenChecks,
  isBrokenCheck
} from '../../../../../../shared/source-control/checks/pr-checks-fix-prompt'
import { PRTriageStrip } from './triage-strip'
import { ConflictingFilesSection, MergeConflictNotice } from './conflict-summary'
import { ChecksList } from './checks-list'
import { PRCommentsList } from '../comments/comments-list'
import { openAnnotationLocation } from '@/components/editor/check-details/actions/check-annotation-open'
import { useTranslate } from '@/i18n/use-translate'
import {
  localizedHostedReviewCopy,
  resolveSupportedHostedReviewCopyProvider
} from '@/i18n/hosted-review-localized-copy'
import { isDetailedChecksPanelReviewProvider } from '../review-state/checks-panel-review'
import type { ChecksPanelActiveContentModel } from './active-content-props'
import { ChecksPanelReviewHeader } from './review-header'
import {
  SummaryOnlyHostedReviewChecks,
  SummaryOnlyReviewActions
} from './summary-only-review-section'

export function ChecksPanelActiveContent({
  model,
  refreshError,
  coldChecks,
  coldComments,
  commentsError
}: {
  model: ChecksPanelActiveContentModel
  refreshError: string | null
  coldChecks: boolean
  coldComments: boolean
  commentsError: string | null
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
    editingTitle,
    getGitLabProjectRef,
    gitLabPipelineCheck,
    handleAddPRComment,
    handleCancelEdit,
    handleDeleteComment,
    handleEditComment,
    handleFixChecksWithAI,
    handleLinkAnotherReview,
    handleLoadCheckDetails,
    handleOpenPR,
    handleOpenStackPR,
    handleRefresh,
    handleReplyToComment,
    handleResolve,
    handleResolveCommentsWithAI,
    handleResolveConflictsWithAI,
    handleSaveTitle,
    handleSetReaction,
    handleStartEdit,
    handleTitleKeyDown,
    handleUnlinkReview,
    isFixingChecksWithAI,
    isRefreshing,
    isResolvingConflictsWithAI,
    linkedAzureDevOpsPR,
    linkedBitbucketPR,
    linkedGiteaPR,
    linkedGitLabMR,
    manualRefreshError,
    pendingCommentResolutionRef,
    pr,
    refreshHostedReviewAfterMutation,
    repo,
    resolveCommentsWithAIDisabledReason,
    saveLaunchActionDefault,
    setAgentComposerState,
    setChecksPanelContentRef,
    settings,
    sourceControlAiActionsVisible,
    stateRequestKey,
    titleDraft,
    titleInputRef,
    titleSaving,
    setTitleDraft
  } = model
  if (!activeReview) {
    return null
  }
  const isDetailedReviewProvider = isDetailedChecksPanelReviewProvider(activeReview.provider)
  const reviewCopy = localizedHostedReviewCopy(
    resolveSupportedHostedReviewCopyProvider(activeReview.provider),
    t
  )
  const reviewShortLabel = activeReview.provider === 'gitlab' ? 'MR' : 'PR'
  const canUnlinkReview = {
    github: true,
    gitlab: linkedGitLabMR !== null,
    bitbucket: linkedBitbucketPR !== null,
    'azure-devops': linkedAzureDevOpsPR !== null,
    gitea: linkedGiteaPR !== null,
    unsupported: false
  }[activeReview.provider]
  const hostedReviewActions =
    activeWorktree && repo ? (
      <HostedReviewActions
        review={activeReview}
        githubPR={pr}
        repo={repo}
        worktree={activeWorktree}
        onRefreshReview={refreshHostedReviewAfterMutation}
      />
    ) : null
  // A failed GitLab parent leads even when its partial job list passes; failed jobs keep their Fix.
  const shouldShowReviewTriageStrip =
    activeConflictReview !== null ||
    (gitLabPipelineCheck !== null && isBrokenCheck(gitLabPipelineCheck)) ||
    getBrokenChecks(checks).length > 0
  const hostedReviewModifierHintDestination = resolveChecksPanelHostedReviewModifierDestination(
    settings,
    Boolean(activeWorktreeId)
  )
  return (
    <div ref={setChecksPanelContentRef} className="flex-1 overflow-auto scrollbar-sleek">
      {refreshError ? (
        <div
          role="alert"
          className="border-b border-border/50 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          {refreshError}
        </div>
      ) : null}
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

        {isDetailedReviewProvider ? (
          editingTitle ? (
            <div className="flex items-center gap-1">
              <ImeInput
                ref={titleInputRef}
                className="flex-1 text-[12px] bg-background border border-border rounded px-2 py-1 text-foreground outline-none focus:ring-1 focus:ring-ring"
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                onKeyDown={handleTitleKeyDown}
                disabled={titleSaving}
              />
              <button
                className="cursor-pointer rounded p-1 text-status-success transition-colors hover:bg-accent disabled:cursor-default disabled:opacity-50"
                title={t('auto.components.right.sidebar.ChecksPanel.2ab7fd4b6d', 'Save')}
                onClick={() => void handleSaveTitle()}
                disabled={titleSaving}
              >
                {titleSaving ? (
                  <LoaderCircle className="size-3.5 animate-spin" />
                ) : (
                  <Check className="size-3.5" />
                )}
              </button>
              <button
                className="cursor-pointer rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-default disabled:opacity-50"
                title={t('auto.components.right.sidebar.ChecksPanel.058039787c', 'Cancel')}
                onClick={handleCancelEdit}
                disabled={titleSaving}
              >
                <X className="size-3.5" />
              </button>
            </div>
          ) : (
            <div
              className="group/title flex items-start gap-1.5 cursor-pointer -mx-1 px-1 py-0.5 rounded hover:bg-accent/40 transition-colors"
              onClick={handleStartEdit}
            >
              <span className="text-[12px] text-foreground leading-snug flex-1">
                {activeReview.title}
              </span>
              <Pencil className="size-3 text-muted-foreground/40 can-hover:opacity-0 group-hover/title:opacity-100 transition-opacity shrink-0 mt-0.5" />
            </div>
          )
        ) : (
          <div className="text-[12px] text-foreground leading-snug">{activeReview.title}</div>
        )}

        {activeReview.updatedAt && (
          <ChecksPanelUpdatedAtMetadata
            reviewShortLabel={reviewShortLabel}
            updatedAt={activeReview.updatedAt}
          />
        )}
        {isDetailedReviewProvider ? (
          hostedReviewActions
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <SummaryOnlyReviewActions
              providerName={reviewCopy.providerName}
              onOpenReview={handleOpenPR}
            />
            {hostedReviewActions}
          </div>
        )}
      </div>

      {isDetailedReviewProvider && shouldShowReviewTriageStrip && sourceControlAiActionsVisible && (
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
      )}
      {activeConflictReview && (
        <>
          {/* The triage strip owns Resolve; these sections only provide conflict information. */}
          <ConflictingFilesSection pr={activeConflictReview} />
          <MergeConflictNotice
            pr={activeConflictReview}
            isRefreshingConflictDetails={isRefreshing || conflictDetailsRefreshing}
          />
        </>
      )}
      {!isDetailedReviewProvider ? (
        <SummaryOnlyHostedReviewChecks
          review={activeReview}
          providerName={reviewCopy.providerName}
        />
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
        </>
      )}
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
