import React from 'react'
import {
  forgeCredentialTarget,
  forgeOwnerHostIdForWorkspace
} from '@/runtime/source-control/forge/forge-credential-target'
import { DetachedHeadBadge } from '@/components/source-control/DetachedHeadBadge'
import HostedReviewActions from '@/components/right-sidebar/hosted-review/provider-actions/HostedReviewActions'
import { SourceControlAgentActionDialog } from '@/components/right-sidebar/source-control/ai/SourceControlAgentActionDialog'
import { ChecksPanelUpdatedAtMetadata } from '@/components/right-sidebar/checks-panel/presentation/checks-panel-updated-at-metadata'
import { resolveChecksPanelHostedReviewModifierDestination } from '@/components/right-sidebar/checks-panel/review-actions/checks-panel-hosted-review-click-routing'
import { clearPendingPRCommentAiAck } from '@/components/right-sidebar/checks-panel/comments/pr-comments-ai-launch-ack'
import { PRCommentsList } from '@/components/right-sidebar/checks-panel/comments/comments-list'
import { openAnnotationLocation } from '@/components/editor/check-details/actions/check-annotation-open'
import type { ChecksPanelActiveContentModel } from '@/components/right-sidebar/checks-panel/presentation/active-content-props'
import { useTranslate } from '@/i18n/use-translate'
import { PullRequestTabTitle } from './PullRequestTabTitle'
import { PullRequestTabTopBar } from './PullRequestTabTopBar'

export function PullRequestTabView({
  model,
  refreshError,
  coldComments,
  commentsError
}: {
  model: ChecksPanelActiveContentModel
  refreshError: string | null
  coldComments: boolean
  commentsError: string | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const { activeReview, activeWorktree, pr, repo } = model
  if (!activeReview) {
    return null
  }

  const reviewShortLabel = activeReview.provider === 'gitlab' ? 'MR' : 'PR'
  const headBranch = activeWorktree?.branch?.replace(/^refs\/heads\//, '') ?? null
  const baseBranch = activeReview.baseRefName ?? null
  const runtimeTarget = repo
    ? () =>
        forgeCredentialTarget({
          repoOwnerExecutionHostId: forgeOwnerHostIdForWorkspace(repo, activeWorktree)
        })
    : null

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-background">
      {refreshError ? (
        <div
          role="alert"
          className="shrink-0 border-b border-border/50 bg-destructive/10 px-4 py-2 text-xs text-destructive"
        >
          {refreshError}
        </div>
      ) : null}

      <PullRequestTabTopBar
        review={activeReview}
        isRefreshing={model.isRefreshing}
        canUnlinkReview={activeReview.provider === 'github' ? true : model.linkedGitLabMR !== null}
        modifierHintDestination={resolveChecksPanelHostedReviewModifierDestination(
          model.settings,
          Boolean(model.activeWorktreeId)
        )}
        onRefresh={() => void model.handleRefresh()}
        onOpenReview={(event) => model.handleOpenPR(event as React.MouseEvent<HTMLButtonElement>)}
        onUnlinkReview={model.handleUnlinkReview}
        onLinkAnotherReview={model.handleLinkAnotherReview}
      />

      <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-4 py-2">
        <div role="tablist" aria-label={t('pullRequestTab.views', 'Pull request views')}>
          <button
            type="button"
            role="tab"
            aria-selected="true"
            className="inline-flex h-7 items-center rounded-full bg-accent px-3 text-xs font-medium text-foreground"
          >
            {t('pullRequestTab.overview', 'Overview')}
          </button>
        </div>
        <div className="flex-1" />
        {activeWorktree && repo ? (
          <div className="shrink-0">
            <HostedReviewActions
              review={activeReview}
              githubPR={pr}
              repo={repo}
              worktree={activeWorktree}
              onRefreshReview={model.refreshHostedReviewAfterMutation}
            />
          </div>
        ) : null}
      </div>

      <div
        ref={model.setChecksPanelContentRef}
        className="scrollbar-sleek @container min-h-0 flex-1 overflow-y-auto"
      >
        <div className="mx-auto flex max-w-[1160px] flex-row items-start gap-10 px-6 pb-12 pt-4">
          <div className="min-w-0 max-w-[820px] flex-1">
            <PullRequestTabTitle model={model} />
            <div className="mb-4 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              {baseBranch && headBranch ? (
                <span className="inline-flex items-center gap-1.5 font-mono text-[11px]">
                  <span>{baseBranch}</span>
                  <span aria-hidden>←</span>
                  <span>{headBranch}</span>
                </span>
              ) : headBranch ? (
                <span className="font-mono text-[11px]">{headBranch}</span>
              ) : null}
              {activeReview.updatedAt ? (
                <ChecksPanelUpdatedAtMetadata
                  reviewShortLabel={reviewShortLabel}
                  updatedAt={activeReview.updatedAt}
                />
              ) : null}
              {model.detachedHeadDisplay ? (
                <DetachedHeadBadge display={model.detachedHeadDisplay} side="bottom" />
              ) : null}
            </div>
            <PRCommentsList
              imageUploadAddress={
                pr && repo && runtimeTarget
                  ? () => ({
                      runtime: runtimeTarget(),
                      target: {
                        kind: 'repo',
                        repo: repo.id,
                        source: 'origin',
                        ownerRepo: pr.prRepo ?? undefined
                      }
                    })
                  : undefined
              }
              editImageUploadAddress={
                pr?.prRepo && runtimeTarget
                  ? () => ({
                      runtime: runtimeTarget(),
                      target: { kind: 'slug', ...pr.prRepo!, wakeWslDistro: true }
                    })
                  : undefined
              }
              comments={model.comments}
              commentsError={model.manualRefreshError ? null : commentsError}
              commentsLoading={model.commentsLoading}
              loadingSkeleton={coldComments}
              commentsRead={model.commentsLoaded}
              reviewKind={reviewShortLabel}
              commentsDisabled={!model.canTargetPRComments}
              commentsDisabledReason={model.commentsDisabledReason}
              selectionContextKey={model.stateRequestKey}
              selectionClearRequest={model.commentsSelectionClearRequest}
              resolveCommentsWithAIDisabled={Boolean(model.resolveCommentsWithAIDisabledReason)}
              resolveCommentsWithAIDisabledReason={model.resolveCommentsWithAIDisabledReason}
              onAddComment={pr ? model.handleAddPRComment : undefined}
              onResolveSelectedCommentsWithAI={
                model.sourceControlAiActionsVisible ? model.handleResolveCommentsWithAI : undefined
              }
              onReply={pr ? model.handleReplyToComment : undefined}
              onResolve={pr || model.activeGitLabReview ? model.handleResolve : undefined}
              onEditComment={pr ? model.handleEditComment : undefined}
              onDeleteComment={pr ? model.handleDeleteComment : undefined}
              onSetReaction={model.canTargetPRComments ? model.handleSetReaction : undefined}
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
          </div>
        </div>
      </div>

      <SourceControlAgentActionDialog
        open={model.sourceControlAiActionsVisible && model.agentComposerState !== null}
        onOpenChange={(open) => {
          if (!open) {
            model.setAgentComposerState(null)
            if (!model.commentResolutionLaunchAcceptedRef.current) {
              model.pendingCommentResolutionRef.current = null
              model.claimedCommentResolutionRef.current = null
              clearPendingPRCommentAiAck()
            }
          }
        }}
        actionId={model.agentComposerState?.actionId ?? 'fixChecks'}
        title={
          model.agentComposerState?.title ??
          t('auto.components.right.sidebar.ChecksPanel.7fad8509fe', 'Fix With AI')
        }
        description={model.agentComposerState?.description ?? ''}
        baseCommandInput={model.agentComposerState?.prompt ?? ''}
        worktreeId={model.activeWorktreeId}
        groupId={model.activeWorktreeId}
        connectionId={model.activeConnectionId}
        repoId={repo?.id ?? null}
        promptDelivery="submit-after-ready"
        launchPlatform={model.activeSourceControlLaunchPlatform}
        launchSource={model.agentComposerState?.launchSource ?? 'task_page'}
        onSaveAgentDefault={model.saveLaunchActionDefault}
        {...model.agentComposerState?.launchContext}
      />
    </div>
  )
}
