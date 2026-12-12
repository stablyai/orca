import React, { useMemo } from 'react'
import { Send, SlidersHorizontal, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import {
  SendNotesButton,
  SendNotesSlot
} from '@/components/editor/review-note-delivery/SendNotesButton'
import {
  forgeCredentialTarget,
  forgeOwnerHostIdForWorkspace
} from '@/runtime/source-control/forge/forge-credential-target'
import { openAnnotationLocation } from '@/components/editor/check-details/actions/check-annotation-open'
import type { ChecksPanelActiveContentModel } from '@/components/right-sidebar/checks-panel/presentation/active-content-props'
import { ResolvedCommentGroupsSection } from '@/components/right-sidebar/checks-panel/comments/comment-group'
import { CommentsListLoading } from '@/components/right-sidebar/checks-panel/comments/comments-list-loading'
import { checksPanelReviewStableKey } from '@/components/right-sidebar/checks-panel/comments/pr-comments-ai-launch-ack'
import { RightPanelCommentComposer } from '@/components/right-sidebar/checks-panel/comments/right-panel-comment-composer'
import {
  getPRCommentsListDisplayModeLabel,
  PR_COMMENT_LIST_DISPLAY_MODES,
  useCommentsListState
} from '@/components/right-sidebar/checks-panel/comments/use-comments-list-state'
import type { PRCheckDetail } from '../../../../shared/github/checks/check-types'
import type { GitHubIssueTimelineItem } from '../../../../shared/github/comments/comment-types'
import type { PRCommentAudienceFilter } from '../../../../shared/source-control/review-comments/pr-comment-audience'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { buildPullRequestActivity } from './build-pull-request-activity'
import { PullRequestTabActivityEvent } from './PullRequestTabActivityEvent'

const EMPTY_TIMELINE_ITEMS: readonly GitHubIssueTimelineItem[] = []
const EMPTY_CHECKS: readonly PRCheckDetail[] = []

export function PullRequestTabActivity({
  model,
  coldComments,
  commentsError,
  timelineItems,
  openedAuthor,
  openedAt
}: {
  model: ChecksPanelActiveContentModel
  coldComments: boolean
  commentsError: string | null
  timelineItems?: readonly GitHubIssueTimelineItem[]
  openedAuthor?: string | null
  openedAt?: string
}): React.JSX.Element {
  const t = useTranslate()
  const { activeReview, activeWorktree, checks, comments, commentsLoading, pr, repo } = model
  const runtimeTarget = repo
    ? () =>
        forgeCredentialTarget({
          repoOwnerExecutionHostId: forgeOwnerHostIdForWorkspace(repo, activeWorktree)
        })
    : null
  const imageUploadAddress =
    pr && repo && runtimeTarget
      ? () => ({
          runtime: runtimeTarget(),
          target: {
            kind: 'repo' as const,
            repo: repo.id,
            source: 'origin' as const,
            ownerRepo: pr.prRepo ?? undefined
          }
        })
      : undefined
  const editImageUploadAddress =
    pr?.prRepo && runtimeTarget
      ? () => ({
          runtime: runtimeTarget(),
          target: { kind: 'slug' as const, ...pr.prRepo!, wakeWslDistro: true }
        })
      : undefined
  const onAddComment = pr ? model.handleAddPRComment : undefined
  const onResolveSelectedCommentsWithAI = model.sourceControlAiActionsVisible
    ? model.handleResolveCommentsWithAI
    : undefined
  const onReply = pr ? model.handleReplyToComment : undefined
  const onResolve = pr || model.activeGitLabReview ? model.handleResolve : undefined
  const onEditComment = pr ? model.handleEditComment : undefined
  const onDeleteComment = pr ? model.handleDeleteComment : undefined
  const onSetReaction = model.canTargetPRComments ? model.handleSetReaction : undefined
  const onOpenLocation = activeWorktree
    ? (path: string, line: number) =>
        openAnnotationLocation({
          worktreeId: activeWorktree.id,
          executionHostId: activeWorktree.hostId,
          path,
          line
        })
    : undefined
  const commentsDisabled = !model.canTargetPRComments
  const resolveWithAIDisabled = Boolean(model.resolveCommentsWithAIDisabledReason)

  const state = useCommentsListState({
    imageUploadAddress,
    editImageUploadAddress,
    comments,
    commentsError: model.manualRefreshError ? null : commentsError,
    commentsLoading,
    reviewKind: activeReview?.provider === 'gitlab' ? 'MR' : 'PR',
    commentsDisabled,
    commentsDisabledReason: model.commentsDisabledReason,
    selectionContextKey: model.stateRequestKey,
    selectionClearRequest: model.commentsSelectionClearRequest,
    resolveCommentsWithAIDisabled: resolveWithAIDisabled,
    resolveCommentsWithAIDisabledReason: model.resolveCommentsWithAIDisabledReason,
    onAddComment,
    onResolveSelectedCommentsWithAI,
    onReply,
    onResolve,
    onEditComment,
    onDeleteComment,
    onSetReaction,
    onOpenLocation,
    agentTerminology: true,
    defaultDisplayMode: 'timeline'
  })

  const isGitHub = activeReview?.provider === 'github'
  const effectiveTimelineItems = isGitHub
    ? (timelineItems ?? EMPTY_TIMELINE_ITEMS)
    : EMPTY_TIMELINE_ITEMS
  const effectiveChecks = isGitHub ? checks : EMPTY_CHECKS
  const activityItems = useMemo(
    () =>
      buildPullRequestActivity(
        effectiveTimelineItems,
        state.timelineGroups,
        effectiveChecks,
        isGitHub && openedAuthor && openedAt ? { author: openedAuthor, createdAt: openedAt } : null
      ),
    [
      effectiveChecks,
      effectiveTimelineItems,
      isGitHub,
      openedAt,
      openedAuthor,
      state.timelineGroups
    ]
  )

  const emptyReadError = comments.length === 0 && !model.manualRefreshError ? commentsError : null
  const filters: { value: PRCommentAudienceFilter; label: string }[] = [
    { value: 'all', label: t('auto.lib.pr.comment.audience.27ce73211c', 'All') },
    { value: 'human', label: t('pullRequestTab.activity.filterPeople', 'People') },
    { value: 'bot', label: t('pullRequestTab.activity.filterAgents', 'Agents') }
  ]
  const emptyCopy =
    state.commentFilter === 'bot'
      ? t('pullRequestTab.activity.emptyAgents', 'No agent comments.')
      : state.commentFilter === 'human'
        ? t('pullRequestTab.activity.emptyPeople', 'No people comments.')
        : t('auto.lib.pr.comment.audience.empty.all', 'No comments yet.')

  return (
    <section className="mt-6" aria-label={t('pullRequestTab.activity.heading', 'Activity')}>
      <div className="mb-3.5 flex flex-wrap items-center gap-2">
        <h2 className="text-[13px] font-medium text-foreground">
          {t('pullRequestTab.activity.heading', 'Activity')}
        </h2>
        <div className="flex-1" />
        {comments.length > 0 ? (
          <div
            role="group"
            aria-label={t('pullRequestTab.activity.filterAria', 'Filter comments')}
            className="inline-flex overflow-hidden rounded-md border border-input"
          >
            {filters.map((filter, index) => {
              const active = state.commentFilter === filter.value
              return (
                <button
                  key={filter.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => state.setCommentFilter(filter.value)}
                  className={cn(
                    'inline-flex h-6 items-center gap-1 px-2 text-[11.5px] transition-colors',
                    index > 0 && 'border-l border-input',
                    active
                      ? 'bg-secondary text-foreground'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  <span>{filter.label}</span>
                  <span className="tabular-nums text-[10.5px] text-muted-foreground">
                    {state.commentCounts[filter.value]}
                  </span>
                </button>
              )
            })}
          </div>
        ) : null}

        {state.canShowResolveWithAI ? (
          state.isSelectingForAI ? (
            <div className="flex items-center gap-1">
              <SendNotesSlot>
                {state.selectedCommentQueueCount > 0 ? (
                  <SendNotesButton
                    count={state.selectedCommentQueueCount}
                    noun="comments"
                    chevron={false}
                    flush
                    disabled={commentsLoading || resolveWithAIDisabled}
                    title={
                      resolveWithAIDisabled ? model.resolveCommentsWithAIDisabledReason : undefined
                    }
                    onClick={() => onResolveSelectedCommentsWithAI?.(state.selectedGroups)}
                  />
                ) : null}
              </SendNotesSlot>
              <Button
                type="button"
                variant="ghost-muted"
                size="icon-xs"
                aria-label={t(
                  'auto.components.right.sidebar.checks.panel.content.a6de3e5a20',
                  'Clear queued comments'
                )}
                onClick={state.clearSelection}
              >
                <X className="size-3" />
              </Button>
            </div>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={commentsLoading || resolveWithAIDisabled}
              title={resolveWithAIDisabled ? model.resolveCommentsWithAIDisabledReason : undefined}
              onClick={() => onResolveSelectedCommentsWithAI?.(state.selectableGroups)}
            >
              <Send className="size-3" />
              {t('pullRequestTab.activity.sendUnresolved', 'Send {{count}} unresolved', {
                count: state.selectableGroups.length
              })}
            </Button>
          )
        ) : null}

        {comments.length > 0 ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost-muted"
                size="icon-xs"
                aria-label={t(
                  'auto.components.right.sidebar.checks.panel.content.f5cf324efa',
                  'Comment display options'
                )}
              >
                <SlidersHorizontal className="size-3" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" side="bottom" sideOffset={6}>
              <DropdownMenuLabel>
                {t('auto.components.right.sidebar.checks.panel.content.5e6e5a13fa', 'View')}
              </DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={state.displayMode}
                onValueChange={(v) => {
                  if (v === 'triage' || v === 'timeline') {
                    state.setDisplayMode(v)
                  }
                }}
              >
                {PR_COMMENT_LIST_DISPLAY_MODES.map((mode) => (
                  <DropdownMenuRadioItem key={mode} value={mode}>
                    {getPRCommentsListDisplayModeLabel(mode, t)}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>

      {comments.length >= 100 ? (
        <div className="mb-2 text-[11px] text-muted-foreground">
          {t(
            'auto.components.right.sidebar.checks.panel.content.751f7c6e5c',
            'Showing first 100 comments per source'
          )}
        </div>
      ) : null}
      {emptyReadError ? (
        <div role="alert" className="py-4 text-xs break-words text-destructive">
          {emptyReadError}
        </div>
      ) : null}

      {coldComments ? (
        <CommentsListLoading presentation={state.presentation} />
      ) : state.displayMode === 'timeline' && activityItems.length > 0 ? (
        <div className="flex flex-col gap-3.5">
          {activityItems.map((item) =>
            item.kind === 'comment_group' ? (
              state.renderCommentGroup(item.group)
            ) : (
              <PullRequestTabActivityEvent key={item.id} item={item} />
            )
          )}
        </div>
      ) : comments.length === 0 ? (
        !emptyReadError &&
        model.commentsLoaded && (
          <div className="py-4 text-xs text-muted-foreground">
            {t('auto.lib.pr.comment.audience.empty.all', 'No comments yet.')}
          </div>
        )
      ) : state.visibleComments.length === 0 ? (
        <div className="py-4 text-xs text-muted-foreground">{emptyCopy}</div>
      ) : (
        <div className="flex flex-col gap-3">
          {state.displayMode === 'timeline' ? (
            state.timelineGroups.map(state.renderCommentGroup)
          ) : (
            <>
              {state.triageGroups.open.map(state.renderCommentGroup)}
              {state.triageGroups.conversation.map(state.renderCommentGroup)}
              <ResolvedCommentGroupsSection
                imageUploadAddress={imageUploadAddress}
                editImageUploadAddress={editImageUploadAddress}
                groups={state.triageGroups.resolved}
                botAuthorOverrides={state.botAuthorOverrides}
                replyingCommentId={state.replyingCommentId}
                now={state.now}
                replyDisabled={commentsDisabled}
                replyDisabledReason={model.commentsDisabledReason}
                presentation={state.presentation}
                onResolve={onResolve}
                onStartReply={state.setReplyingCommentId}
                onCancelReply={(id) =>
                  state.setReplyingCommentId((cur) => (cur === id ? null : cur))
                }
                onReply={onReply}
                onEditComment={onEditComment}
                onDeleteComment={onDeleteComment}
                onSetReaction={onSetReaction}
                onOpenLocation={onOpenLocation}
                agentTerminology
              />
            </>
          )}
        </div>
      )}

      {onAddComment ? (
        <div className="mt-4">
          <RightPanelCommentComposer
            key={checksPanelReviewStableKey(model.stateRequestKey)}
            imageUploadAddress={imageUploadAddress}
            placeholder={t('pullRequestTab.activity.leaveComment', 'Leave a comment…')}
            submitLabel={t('pullRequestTab.activity.commentSubmit', 'Comment')}
            disabled={commentsDisabled}
            disabledReason={model.commentsDisabledReason}
            onSubmit={onAddComment}
          />
        </div>
      ) : null}
    </section>
  )
}
