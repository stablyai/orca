import React, { useCallback, useMemo, useState } from 'react'
import { DetachedHeadBadge } from '@/components/source-control/DetachedHeadBadge'
import { GitHubUserAvatar } from '@/components/github/github-user-avatar'
import { GitHubWorkItemTargetContext } from '@/components/github-item-dialog/load-item-details/github-work-item-target-context'
import { useGitHubWorkItemDetails } from '@/components/github-item-dialog/load-item-details/use-github-work-item-details'
import {
  patchCachedPRReviewRequests,
  patchCachedWorkItemBody
} from '@/components/github-item-dialog/load-item-details/work-item-details-cache'
import HostedReviewActions from '@/components/right-sidebar/hosted-review/provider-actions/HostedReviewActions'
import { SourceControlAgentActionDialog } from '@/components/right-sidebar/source-control/ai/SourceControlAgentActionDialog'
import { ChecksPanelUpdatedAtMetadata } from '@/components/right-sidebar/checks-panel/presentation/checks-panel-updated-at-metadata'
import { resolveChecksPanelHostedReviewModifierDestination } from '@/components/right-sidebar/checks-panel/review-actions/checks-panel-hosted-review-click-routing'
import { clearPendingPRCommentAiAck } from '@/components/right-sidebar/checks-panel/comments/pr-comments-ai-launch-ack'
import type { ChecksPanelActiveContentModel } from '@/components/right-sidebar/checks-panel/presentation/active-content-props'
import { useTranslate } from '@/i18n/use-translate'
import { buildTaskSourceContextFromRepo } from '../../../../shared/work-items/task-source-context'
import type { GitHubWorkItemDetails } from '../../../../shared/github/work-items/work-item-types'
import { PullRequestTabActivity } from './PullRequestTabActivity'
import {
  getLinkedIssueLabel,
  PullRequestTabDescription,
  PullRequestTabLinkedIssueBox,
  usePullRequestTabWorkItem
} from './PullRequestTabGitHubDetail'
import { PullRequestTabDiffPane, PullRequestTabSwitcherRow } from './PullRequestTabDiffAndPickers'
import { PullRequestTabNarrowBadges } from './PullRequestTabNarrowBadges'
import { PullRequestTabSideColumn } from './PullRequestTabSideColumn'
import { PullRequestTabTitle } from './PullRequestTabTitle'
import { PullRequestTabTopBar } from './PullRequestTabTopBar'

export function PullRequestTabView({
  model,
  isVisible = true,
  refreshError,
  coldChecks,
  coldComments,
  commentsError,
  githubDetailsOverride
}: {
  model: ChecksPanelActiveContentModel
  isVisible?: boolean
  refreshError: string | null
  coldChecks: boolean
  coldComments: boolean
  commentsError: string | null
  githubDetailsOverride?: GitHubWorkItemDetails | null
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
    comments,
    detachedHeadDisplay,
    handleRefresh,
    isRefreshing,
    linkedGitLabMR,
    pendingCommentResolutionRef,
    pr,
    repo,
    setAgentComposerState,
    settings,
    sourceControlAiActionsVisible,
    titleInputRef
  } = model

  const headBranch = activeWorktree?.branch?.replace(/^refs\/heads\//, '') ?? null
  const reviewProvider = activeReview?.provider
  const workItem = usePullRequestTabWorkItem(activeReview, repo, activeWorktree)
  const sourceContext = useMemo(
    () =>
      repo && reviewProvider === 'github'
        ? buildTaskSourceContextFromRepo({ provider: 'github', projectId: repo.id, repo })
        : null,
    [repo, reviewProvider]
  )
  const liveDetails = useGitHubWorkItemDetails({
    workItem: githubDetailsOverride || !isVisible ? null : workItem,
    repoPath: repo?.path ?? null,
    effectiveRepoId: repo?.id ?? null,
    sourceContext,
    skipChecksAndComments: true
  })

  const details = githubDetailsOverride ?? liveDetails.details
  const displayWorkItem = githubDetailsOverride
    ? { ...githubDetailsOverride.item, repoId: repo?.id ?? '' }
    : (liveDetails.displayWorkItem ?? workItem)
  const detailsLoaded = githubDetailsOverride ? true : liveDetails.detailsLoaded
  const detailsPending = githubDetailsOverride ? false : liveDetails.detailsPending
  const files = useMemo(() => details?.files ?? [], [details?.files])
  const reviewKey = activeReview
    ? `${activeReview.provider}:${activeReview.number}:${activeReview.url}`
    : ''
  const [tabState, setTabState] = useState<{
    reviewKey: string
    tab: 'overview' | 'diff'
    scrollToFilePath: string | null
  }>({ reviewKey, tab: 'overview', scrollToFilePath: null })
  if (tabState.reviewKey !== reviewKey) {
    setTabState({ reviewKey, tab: 'overview', scrollToFilePath: null })
  }
  const { tab: activeTab, scrollToFilePath } = tabState
  const diffComments = useMemo(() => {
    const optimistic = liveDetails.details?.comments
    if (!optimistic?.length) {
      return comments
    }
    const ids = new Set(comments.map((c) => c.id))
    const extra = optimistic.filter((c) => !ids.has(c.id))
    return extra.length ? [...comments, ...extra] : comments
  }, [comments, liveDetails.details?.comments])
  const sourceLabels = displayWorkItem?.labels
  const [labelSync, setLabelSync] = useState({
    reviewKey,
    sourceLabels,
    labels: sourceLabels ?? []
  })
  if (labelSync.reviewKey !== reviewKey || labelSync.sourceLabels !== sourceLabels) {
    setLabelSync({ reviewKey, sourceLabels, labels: sourceLabels ?? [] })
  }
  const setLocalLabels = useCallback(
    (next: string[]) => setLabelSync((prev) => ({ ...prev, labels: next })),
    []
  )
  const handleOpenFileDiff = useCallback(
    (filePath: string) => setTabState({ reviewKey, tab: 'diff', scrollToFilePath: filePath }),
    [reviewKey]
  )
  const handleScrollToFileHandled = useCallback(
    () => setTabState((prev) => ({ ...prev, scrollToFilePath: null })),
    []
  )

  const diffStats = useMemo(() => {
    let additions = 0
    let deletions = 0
    for (const f of files) {
      additions += f.additions
      deletions += f.deletions
    }
    return files.length ? { additions, deletions } : null
  }, [files])

  if (!activeReview) {
    return null
  }

  const isGitHub = activeReview.provider === 'github'
  const reviewShortLabel = activeReview.provider === 'gitlab' ? 'MR' : 'PR'
  const baseBranch = activeReview.baseRefName ?? displayWorkItem?.baseRefName ?? null
  const displayHeadBranch = headBranch ?? displayWorkItem?.branchName ?? null
  const canReview =
    isGitHub &&
    (activeReview.state === 'open' || activeReview.state === 'draft') &&
    Boolean(activeReview.url && /^https?:\/\//i.test(activeReview.url))
  const reviewUrl = activeReview.url ? `${activeReview.url.replace(/\/$/, '')}/files` : ''

  const githubPickerContext =
    isGitHub && displayWorkItem
      ? {
          item: displayWorkItem,
          repoPath: repo?.path ?? null,
          repoId: repo?.id ?? null,
          sourceContext,
          localLabels: labelSync.labels,
          onLabelsChange: setLocalLabels,
          onMutated: liveDetails.invalidateCurrentDetailsCache
        }
      : null

  const githubSideDetail =
    isGitHub && displayWorkItem
      ? {
          workItem: displayWorkItem,
          repoPath: repo?.path ?? null,
          sourceContext,
          loading: detailsPending,
          files,
          onMutated: liveDetails.invalidateCurrentDetailsCache,
          onReviewersRequested: (nextReviewRequests) => {
            if (liveDetails.detailsCacheKey) {
              patchCachedPRReviewRequests(liveDetails.detailsCacheKey, nextReviewRequests)
            }
          },
          onOpenFileDiff: handleOpenFileDiff,
          onOpenAllDiff: () => setTabState({ reviewKey, tab: 'diff', scrollToFilePath: null })
        }
      : null

  const handleResetAgentDialog = (open: boolean) => {
    if (!open) {
      setAgentComposerState(null)
      if (!commentResolutionLaunchAcceptedRef.current) {
        pendingCommentResolutionRef.current = null
        claimedCommentResolutionRef.current = null
        clearPendingPRCommentAiAck()
      }
    }
  }

  return (
    <GitHubWorkItemTargetContext.Provider value={liveDetails.targetContext}>
      <div className="@container flex h-full min-h-0 w-full flex-col overflow-hidden bg-background">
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
          linkedIssueLabel={getLinkedIssueLabel(activeWorktree)}
          diffStats={diffStats}
          githubPickerContext={githubPickerContext}
          onRefresh={() => {
            void handleRefresh()
            liveDetails.invalidateCurrentDetailsCache()
          }}
          onOpenReview={model.handleOpenPR}
          onUnlinkReview={model.handleUnlinkReview}
          onLinkAnotherReview={model.handleLinkAnotherReview}
        />

        <PullRequestTabSwitcherRow
          activeTab={activeTab}
          showDiffTab={Boolean(isGitHub && displayWorkItem)}
          fileCount={files.length}
          canReview={canReview}
          reviewUrl={reviewUrl}
          onTabChange={(tab) => setTabState({ reviewKey, tab, scrollToFilePath: null })}
          mergeActions={
            activeWorktree && repo ? (
              <HostedReviewActions
                review={activeReview}
                githubPR={pr}
                repo={repo}
                worktree={activeWorktree}
                onRefreshReview={model.refreshHostedReviewAfterMutation}
              />
            ) : null
          }
        />

        {activeTab === 'diff' && isGitHub && displayWorkItem ? (
          <PullRequestTabDiffPane
            workItem={displayWorkItem}
            files={files}
            filesUnavailable={Boolean(details?.filesUnavailable)}
            detailsPending={detailsPending}
            detailsLoaded={detailsLoaded}
            comments={diffComments}
            repoPath={repo?.path ?? ''}
            repoId={repo?.id ?? ''}
            sourceContext={sourceContext}
            headSha={details?.headSha}
            baseSha={details?.baseSha}
            pendingViewedPaths={liveDetails.pendingViewedPaths}
            scrollToFilePath={scrollToFilePath}
            onScrollToFileHandled={handleScrollToFileHandled}
            onRetry={liveDetails.invalidateCurrentDetailsCache}
            onCommentAdded={(comment) => {
              liveDetails.appendOptimisticComment(comment)
              void handleRefresh()
            }}
            onViewedChange={liveDetails.handlePRFileViewedChange}
          />
        ) : (
          <div
            ref={model.setChecksPanelContentRef}
            className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto"
          >
            <div className="mx-auto flex max-w-[1160px] flex-row items-start px-5 pb-10 pt-3 @[860px]:gap-10 @[860px]:px-6 @[860px]:pb-12 @[860px]:pt-4">
              <div className="min-w-0 flex-1 @[860px]:max-w-[820px]">
                <PullRequestTabTitle
                  title={activeReview.title}
                  editingTitle={model.editingTitle}
                  titleDraft={model.titleDraft}
                  titleSaving={model.titleSaving}
                  titleInputRef={titleInputRef}
                  onTitleDraftChange={model.setTitleDraft}
                  onTitleKeyDown={model.handleTitleKeyDown}
                  onStartEdit={model.handleStartEdit}
                  onSaveTitle={() => void model.handleSaveTitle()}
                  onCancelEdit={model.handleCancelEdit}
                />
                <div className="mb-4 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  {displayWorkItem?.author ? (
                    <span className="inline-flex items-center gap-1.5 text-foreground">
                      <GitHubUserAvatar
                        login={displayWorkItem.author}
                        avatarUrl={displayWorkItem.authorAvatarUrl}
                        className="size-4"
                      />
                      <span className="font-medium">{displayWorkItem.author}</span>
                      <span aria-hidden className="text-muted-foreground/60">
                        ·
                      </span>
                    </span>
                  ) : null}
                  {baseBranch && displayHeadBranch ? (
                    <span className="inline-flex items-center gap-1.5 font-mono text-[11px]">
                      <span>{baseBranch}</span>
                      <span aria-hidden>←</span>
                      <span>{displayHeadBranch}</span>
                    </span>
                  ) : displayHeadBranch ? (
                    <span className="font-mono text-[11px]">{displayHeadBranch}</span>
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
                <PullRequestTabNarrowBadges
                  model={model}
                  coldChecks={coldChecks}
                  githubDetail={githubSideDetail}
                />
                {activeWorktree ? <PullRequestTabLinkedIssueBox worktree={activeWorktree} /> : null}
                {isGitHub && displayWorkItem ? (
                  <PullRequestTabDescription
                    key={liveDetails.detailsCacheKey ?? displayWorkItem.id}
                    item={displayWorkItem}
                    repoPath={repo?.path ?? null}
                    sourceContext={sourceContext}
                    body={details?.body ?? ''}
                    bodyImageUrls={details?.bodyImageUrls}
                    comments={comments}
                    participants={details?.participants ?? []}
                    loading={detailsPending}
                    detailsLoaded={detailsLoaded}
                    onBodyUpdated={(nextBody, representation) => {
                      if (liveDetails.detailsCacheKey) {
                        patchCachedWorkItemBody(
                          liveDetails.detailsCacheKey,
                          nextBody,
                          representation
                        )
                      }
                    }}
                  />
                ) : null}
                <PullRequestTabActivity
                  model={model}
                  coldComments={coldComments}
                  commentsError={commentsError}
                  timelineItems={details?.timelineItems}
                  openedAuthor={displayWorkItem?.author}
                  openedAt={displayWorkItem?.createdAt}
                />
              </div>
              <PullRequestTabSideColumn
                model={model}
                coldChecks={coldChecks}
                githubDetail={githubSideDetail}
              />
            </div>
          </div>
        )}

        <SourceControlAgentActionDialog
          open={sourceControlAiActionsVisible && agentComposerState !== null}
          onOpenChange={handleResetAgentDialog}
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
          onSaveAgentDefault={model.saveLaunchActionDefault}
          {...agentComposerState?.launchContext}
        />
      </div>
    </GitHubWorkItemTargetContext.Provider>
  )
}
