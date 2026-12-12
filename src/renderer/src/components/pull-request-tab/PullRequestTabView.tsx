import React from 'react'
import { DetachedHeadBadge } from '@/components/source-control/DetachedHeadBadge'
import HostedReviewActions from '@/components/right-sidebar/hosted-review/provider-actions/HostedReviewActions'
import { SourceControlAgentActionDialog } from '@/components/right-sidebar/source-control/ai/SourceControlAgentActionDialog'
import { ChecksPanelUpdatedAtMetadata } from '@/components/right-sidebar/checks-panel/presentation/checks-panel-updated-at-metadata'
import { resolveChecksPanelHostedReviewModifierDestination } from '@/components/right-sidebar/checks-panel/review-actions/checks-panel-hosted-review-click-routing'
import { clearPendingPRCommentAiAck } from '@/components/right-sidebar/checks-panel/comments/pr-comments-ai-launch-ack'
import type { ChecksPanelActiveContentModel } from '@/components/right-sidebar/checks-panel/presentation/active-content-props'
import { useTranslate } from '@/i18n/use-translate'
import { PullRequestTabActivity } from './PullRequestTabActivity'
import { PullRequestTabSideColumn } from './PullRequestTabSideColumn'
import { PullRequestTabTitle } from './PullRequestTabTitle'
import { PullRequestTabTopBar } from './PullRequestTabTopBar'

function clearPendingCommentRefs(
  acceptedRef: React.RefObject<boolean>,
  pendingRef: React.RefObject<unknown>,
  claimedRef: React.RefObject<unknown>
): void {
  if (!acceptedRef.current) {
    pendingRef.current = null
    claimedRef.current = null
    clearPendingPRCommentAiAck()
  }
}

export function PullRequestTabView({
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
    activeReview,
    activeSourceControlLaunchPlatform,
    activeWorktree,
    activeWorktreeId,
    agentComposerState,
    claimedCommentResolutionRef,
    commentResolutionLaunchAcceptedRef,
    detachedHeadDisplay,
    editingTitle,
    handleCancelEdit,
    handleLinkAnotherReview,
    handleOpenPR,
    handleRefresh,
    handleSaveTitle,
    handleStartEdit,
    handleTitleKeyDown,
    handleUnlinkReview,
    isRefreshing,
    linkedGitLabMR,
    pendingCommentResolutionRef,
    pr,
    refreshHostedReviewAfterMutation,
    repo,
    saveLaunchActionDefault,
    setAgentComposerState,
    setChecksPanelContentRef,
    setTitleDraft,
    settings,
    sourceControlAiActionsVisible,
    titleDraft,
    titleInputRef,
    titleSaving
  } = model
  if (!activeReview) {
    return null
  }

  const reviewShortLabel = activeReview.provider === 'gitlab' ? 'MR' : 'PR'
  const headBranch = activeWorktree?.branch?.replace(/^refs\/heads\//, '') ?? null
  const baseBranch = activeReview.baseRefName ?? null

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
        isRefreshing={isRefreshing}
        canUnlinkReview={activeReview.provider === 'github' ? true : linkedGitLabMR !== null}
        modifierHintDestination={resolveChecksPanelHostedReviewModifierDestination(
          settings,
          Boolean(activeWorktreeId)
        )}
        onRefresh={() => void handleRefresh()}
        onOpenReview={handleOpenPR}
        onUnlinkReview={handleUnlinkReview}
        onLinkAnotherReview={handleLinkAnotherReview}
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
              onRefreshReview={refreshHostedReviewAfterMutation}
            />
          </div>
        ) : null}
      </div>

      <div
        ref={setChecksPanelContentRef}
        className="scrollbar-sleek @container min-h-0 flex-1 overflow-y-auto"
      >
        <div className="mx-auto flex max-w-[1160px] flex-row items-start gap-10 px-6 pb-12 pt-4">
          <div className="min-w-0 max-w-[820px] flex-1">
            <PullRequestTabTitle
              title={activeReview.title}
              editingTitle={editingTitle}
              titleDraft={titleDraft}
              titleSaving={titleSaving}
              titleInputRef={titleInputRef}
              onTitleDraftChange={setTitleDraft}
              onTitleKeyDown={handleTitleKeyDown}
              onStartEdit={handleStartEdit}
              onSaveTitle={() => void handleSaveTitle()}
              onCancelEdit={handleCancelEdit}
            />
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
              {detachedHeadDisplay ? (
                <DetachedHeadBadge display={detachedHeadDisplay} side="bottom" />
              ) : null}
            </div>
            <PullRequestTabActivity
              model={model}
              coldComments={coldComments}
              commentsError={commentsError}
            />
          </div>
          <PullRequestTabSideColumn model={model} coldChecks={coldChecks} />
        </div>
      </div>

      <SourceControlAgentActionDialog
        open={sourceControlAiActionsVisible && agentComposerState !== null}
        onOpenChange={(open) => {
          if (!open) {
            setAgentComposerState(null)
            clearPendingCommentRefs(
              commentResolutionLaunchAcceptedRef,
              pendingCommentResolutionRef,
              claimedCommentResolutionRef
            )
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
