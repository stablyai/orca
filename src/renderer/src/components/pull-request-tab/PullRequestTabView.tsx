import React, { useMemo } from 'react'
import { MessageSquareText } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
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
import { hostedReviewToGitHubWorkItem } from '@/lib/source-control/review/hosted-review-to-github-work-item'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { useTranslate } from '@/i18n/use-translate'
import { buildTaskSourceContextFromRepo } from '../../../../shared/work-items/task-source-context'
import type { GitHubWorkItemDetails } from '../../../../shared/github/work-items/work-item-types'
import { PullRequestTabActivity } from './PullRequestTabActivity'
import {
  getLinkedIssueLabel,
  PullRequestTabDescription,
  PullRequestTabLinkedIssueBox
} from './PullRequestTabGitHubDetail'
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

  const headBranch = activeWorktree?.branch?.replace(/^refs\/heads\//, '') ?? null
  const reviewProvider = activeReview?.provider
  const reviewNumber = activeReview?.number
  const reviewTitle = activeReview?.title
  const reviewState = activeReview?.state
  const reviewUrlField = activeReview?.url
  const reviewUpdatedAt = activeReview?.updatedAt
  const reviewHeadSha = activeReview?.headSha
  const reviewBaseRefName = activeReview?.baseRefName
  const reviewDecision = activeReview?.reviewDecision
  const repoId = repo?.id
  const repoHostId = repo?.executionHostId ?? activeWorktree?.hostId
  const workItem = useMemo(
    () =>
      reviewProvider && reviewNumber !== undefined && reviewTitle !== undefined
        ? hostedReviewToGitHubWorkItem(
            {
              provider: reviewProvider,
              number: reviewNumber,
              title: reviewTitle,
              state: reviewState,
              url: reviewUrlField,
              updatedAt: reviewUpdatedAt ?? '',
              headSha: reviewHeadSha,
              baseRefName: reviewBaseRefName,
              reviewDecision
            },
            repoId,
            { branchName: headBranch, repoHostId }
          )
        : null,
    [
      headBranch,
      repoHostId,
      repoId,
      reviewBaseRefName,
      reviewDecision,
      reviewHeadSha,
      reviewNumber,
      reviewProvider,
      reviewState,
      reviewTitle,
      reviewUpdatedAt,
      reviewUrlField
    ]
  )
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

  const diffStats = useMemo(() => {
    if (files.length === 0) {
      return null
    }
    let additions = 0
    let deletions = 0
    for (const file of files) {
      additions += file.additions
      deletions += file.deletions
    }
    return { additions, deletions }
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
  const reviewOnGitHubLabel = t(
    'auto.components.PullRequestPage.reviewOnGitHub',
    'Review on GitHub'
  )

  const githubSideDetail =
    isGitHub && displayWorkItem
      ? {
          workItem: displayWorkItem,
          repoPath: repo?.path ?? null,
          sourceContext,
          loading: detailsPending,
          onMutated: liveDetails.invalidateCurrentDetailsCache,
          onReviewersRequested: (nextReviewRequests) => {
            if (liveDetails.detailsCacheKey) {
              patchCachedPRReviewRequests(liveDetails.detailsCacheKey, nextReviewRequests)
            }
          }
        }
      : null

  return (
    <GitHubWorkItemTargetContext.Provider value={liveDetails.targetContext}>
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
          linkedIssueLabel={getLinkedIssueLabel(activeWorktree)}
          diffStats={diffStats}
          onRefresh={() => {
            void handleRefresh()
            liveDetails.invalidateCurrentDetailsCache()
          }}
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
          <div className="flex shrink-0 items-center gap-1.5">
            {activeWorktree && repo ? (
              <HostedReviewActions
                review={activeReview}
                githubPR={pr}
                repo={repo}
                worktree={activeWorktree}
                onRefreshReview={refreshHostedReviewAfterMutation}
              />
            ) : null}
            {canReview ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="toolbar"
                    onClick={(event) =>
                      openAppHttpLink(reviewUrl, { event, destination: 'system' })
                    }
                    aria-label={reviewOnGitHubLabel}
                  >
                    <MessageSquareText className="size-3.5" />
                    <span>{t('auto.components.PullRequestPage.review', 'Review')}</span>
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom" sideOffset={6}>
                  {reviewOnGitHubLabel}
                </TooltipContent>
              </Tooltip>
            ) : null}
          </div>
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
                      patchCachedWorkItemBody(liveDetails.detailsCacheKey, nextBody, representation)
                    }
                  }}
                />
              ) : null}
              <PullRequestTabActivity
                model={model}
                coldComments={coldComments}
                commentsError={commentsError}
              />
            </div>
            <PullRequestTabSideColumn
              model={model}
              coldChecks={coldChecks}
              githubDetail={githubSideDetail}
            />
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
    </GitHubWorkItemTargetContext.Provider>
  )
}
