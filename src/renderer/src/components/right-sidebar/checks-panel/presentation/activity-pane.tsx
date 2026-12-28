import { useState } from 'react'
import { Plus, SlidersHorizontal, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { sendNotesAccessibleName } from '@/components/editor/review-note-delivery/SendNotesButton'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { sortPRCommentGroupsByRecency } from '@/lib/source-control/review/comments/pr-comment-action-state'
import {
  getPrCommentAudienceFilters,
  getPRCommentAudienceEmptyLabel
} from '@/lib/source-control/review/comments/pr-comment-audience-labels'
import { useNow } from '@/lib/window-activity/use-now'
import {
  getPRCommentGroupId,
  type PRCommentGroup
} from '#shared/source-control/review-comments/pr-comment-groups'
import {
  useCommentsListState,
  type PRCommentsListDisplayMode,
  type PRCommentsListProps
} from '../comments/use-comments-list-state'
import { ActivityEventRow } from './activity-event-row'
import { getActivityEvents, type ActivityEvent, type ActivityEventSource } from './activity-events'
import type { ReviewCommentContext } from './pull-request-review-comment'
import { ReviewCommentError } from './pull-request-review-text-box'
import { PullRequestReviewThread } from './pull-request-review-thread'

type ActivityPaneProps = PRCommentsListProps &
  Pick<ReviewCommentContext, 'githubRepo'> &
  Pick<React.ComponentProps<typeof PullRequestReviewThread>, 'viewer'> & {
    events: ActivityEventSource
    loadingSkeleton: boolean
    /** False until a read settles: an unread list must not claim there are no comments. */
    commentsRead?: boolean
    onRetry: () => void
  }

/** Stays focusable while off, so the keyboard can reach the reason in its tooltip. */
function PaneButton({
  label,
  offReason,
  off = false,
  onClick,
  ...button
}: React.ComponentProps<typeof Button> & {
  label: string
  offReason?: string
  off?: boolean
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost-muted-strong"
          size="icon-xs"
          aria-label={label}
          aria-description={offReason}
          {...button}
          aria-disabled={off || undefined}
          onClick={off ? undefined : onClick}
        />
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-72">
        {offReason ?? label}
      </TooltipContent>
    </Tooltip>
  )
}

function ViewMenu({
  mode,
  boundary,
  onChange
}: {
  mode: PRCommentsListDisplayMode
  boundary: Element | null
  onChange: (mode: PRCommentsListDisplayMode) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <PaneButton
          label={t(
            'auto.components.right.sidebar.checks.panel.content.f5cf324efa',
            'Comment display options'
          )}
        >
          <SlidersHorizontal className="size-4" />
        </PaneButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        collisionBoundary={boundary}
        collisionPadding={4}
        className="w-52 max-w-(--radix-dropdown-menu-content-available-width)"
      >
        <DropdownMenuLabel>
          {t('auto.components.right.sidebar.checks.panel.content.5e6e5a13fa', 'View')}
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={mode}
          onValueChange={(value) => onChange(value === 'timeline' ? value : 'triage')}
        >
          <DropdownMenuRadioItem value="triage" indicator="trailing-check">
            {t('pullRequestSidebar.unresolvedFirst', 'Unresolved first')}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="timeline" indicator="trailing-check">
            {t('auto.components.right.sidebar.checks.panel.content.b13f85d75c', 'Timeline')}
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function ActivityLoading(): React.JSX.Element {
  const bar = 'block h-2.5 rounded bg-muted-foreground/20 dark:bg-muted-foreground/15'
  return (
    // Why: a fast read never flashes bars; reduced motion skips the fade and shows them at once.
    <div
      aria-hidden="true"
      className="flex animate-in flex-col gap-3 fade-in-0 fill-mode-backwards delay-150 motion-reduce:animate-none"
    >
      {['w-3/5', 'w-2/5'].map((width) => (
        <div
          key={width}
          className="rounded-lg border border-border bg-secondary p-3 shadow-xs dark:bg-card"
        >
          <div className="flex h-5 items-center gap-2">
            <span className={cn(bar, 'size-5 shrink-0 rounded-full')} />
            <span className={cn(bar, 'w-24')} />
          </div>
          {['w-4/5', width].map((line) => (
            <div key={line} className="mt-2 flex h-5 items-center">
              <span className={cn(bar, line)} />
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}

/** The Pull request page's Activity tab. The tab panel around it scrolls; the filter row stays on top. */
export function ActivityPane({
  events,
  viewer,
  githubRepo,
  loadingSkeleton,
  commentsRead = true,
  onRetry,
  ...props
}: ActivityPaneProps): React.JSX.Element {
  const t = useTranslate()
  const [pane, setPane] = useState<HTMLElement | null>(null)
  const list = useCommentsListState(props)
  const now = useNow(60_000)
  const { comments, commentsLoading, onAddComment, onResolveSelectedCommentsWithAI: onSend } = props
  const { commentFilter, displayMode, groups, triageGroups, selectedGroups } = list
  const replyDisabledReason = props.commentsDisabled ? props.commentsDisabledReason : undefined
  const sendOff = commentsLoading || Boolean(props.resolveCommentsWithAIDisabled)
  const sendOffReason = props.resolveCommentsWithAIDisabled
    ? props.resolveCommentsWithAIDisabledReason
    : undefined
  const readError = comments.length === 0 ? props.commentsError : null

  // Humans and Bots list comments only.
  const { status, reviews, opened } =
    commentFilter === 'all' ? getActivityEvents(events) : { status: [], reviews: [], opened: [] }
  const ordered =
    displayMode === 'timeline'
      ? // Reviews carry no time, so they stay with the current state on top.
        [...reviews, ...sortPRCommentGroupsByRecency(groups, 'newest-first')]
      : [...triageGroups.open, ...reviews, ...triageGroups.conversation, ...triageGroups.resolved]
  const feed: (ActivityEvent | PRCommentGroup)[] = [...status, ...ordered, ...opened]

  const renderGroup = (group: PRCommentGroup): React.JSX.Element => {
    const id = getPRCommentGroupId(group)
    const queued = list.selectedGroupIds.has(id)
    return (
      <PullRequestReviewThread
        key={id}
        {...props}
        group={group}
        reviewKey={list.reviewKey}
        now={now}
        githubRepo={githubRepo}
        viewer={viewer}
        botAuthorOverrides={list.botAuthorOverrides}
        replyDisabledReason={replyDisabledReason}
        queue={
          list.canShowResolveWithAI && list.selectableGroupsById.has(id)
            ? { queued, onToggle: () => list.toggleGroupSelection(id, !queued) }
            : undefined
        }
      />
    )
  }
  const emptyText =
    commentFilter === 'all'
      ? t('auto.components.GitHubItemDialog.timeline.noActivity', 'No activity yet.')
      : getPRCommentAudienceEmptyLabel(commentFilter, t)

  return (
    <div ref={setPane} className="min-w-0">
      <div className="@container sticky top-0 z-10 bg-sidebar">
        <div className="flex min-h-12 flex-wrap items-center pr-2 pl-1 @max-[240px]:pr-1 @max-[240px]:pl-1.5">
          <div
            role="group"
            aria-label={t('pullRequestSidebar.activityFilter', 'Activity filter')}
            className="flex flex-wrap"
          >
            {getPrCommentAudienceFilters().map(({ value, label }) => (
              <Button
                key={value}
                type="button"
                variant="filter-tab"
                size="filter-tab"
                aria-pressed={commentFilter === value}
                onClick={() => list.setCommentFilter(value)}
              >
                {label}
              </Button>
            ))}
          </div>
          <div className="ml-auto flex">
            {list.canShowResolveWithAI ? (
              <PaneButton
                label={t(
                  'auto.components.right.sidebar.checks.panel.content.d7a2f9c401',
                  'Send unresolved {{value0}} comments',
                  { value0: props.reviewKind ?? 'PR' }
                )}
                offReason={sendOffReason}
                off={sendOff || list.sendAllGroups.length === 0}
                onClick={() => onSend?.(list.sendAllGroups)}
              >
                <Sparkles className="size-4" />
              </PaneButton>
            ) : null}
            <ViewMenu mode={displayMode} boundary={pane} onChange={list.setDisplayMode} />
            {onAddComment ? (
              <PaneButton
                label={t(
                  'auto.components.right.sidebar.checks.panel.content.2b2be92919',
                  'Add comment'
                )}
                offReason={replyDisabledReason}
                off={props.commentsDisabled}
                aria-expanded={list.isAddingComment}
                onClick={list.startAddComment}
              >
                <Plus className="size-4" />
              </PaneButton>
            ) : null}
          </div>
        </div>
        {onSend && selectedGroups.length > 0 ? (
          <div className="flex flex-wrap gap-1.5 px-3 pb-3">
            <PaneButton
              variant="default"
              size="sidebar-form"
              label={sendNotesAccessibleName(t, selectedGroups.length, 'comments')}
              offReason={sendOffReason}
              off={sendOff}
              onClick={() => onSend(selectedGroups)}
            >
              {t('pullRequestSidebar.sendCountToAgent', 'Send {{count}} to agent', {
                count: selectedGroups.length
              })}
            </PaneButton>
            <Button
              type="button"
              variant="ghost"
              size="sidebar-form"
              aria-label={t(
                'auto.components.right.sidebar.checks.panel.content.a6de3e5a20',
                'Clear queued comments'
              )}
              onClick={list.clearSelection}
            >
              {t('pullRequestSidebar.clearQueue', 'Clear')}
            </Button>
          </div>
        ) : null}
      </div>
      <div className="flex flex-col gap-3 px-3 pb-4">
        {comments.length >= 100 ? (
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.right.sidebar.checks.panel.content.751f7c6e5c',
              'Showing first 100 comments per source'
            )}
          </p>
        ) : null}
        {readError ? (
          <ReviewCommentError>
            {readError}{' '}
            <Button
              type="button"
              variant="link-quiet"
              size="inlineInherit"
              aria-disabled={commentsLoading}
              onClick={commentsLoading ? undefined : onRetry}
            >
              {t('common.retry', 'Retry')}
            </Button>
          </ReviewCommentError>
        ) : null}
        {loadingSkeleton ? (
          <ActivityLoading />
        ) : feed.length > 0 ? (
          feed.map((entry) =>
            entry.kind === 'thread' || entry.kind === 'standalone' ? (
              renderGroup(entry)
            ) : (
              <ActivityEventRow key={entry.key} event={entry} now={now} />
            )
          )
        ) : readError || !commentsRead ? null : (
          <p className="py-6 text-center text-sm text-muted-foreground">{emptyText}</p>
        )}
      </div>
      {onAddComment ? (
        <Collapse open={list.isAddingComment}>
          {list.renderAddCommentComposer(false, true)}
        </Collapse>
      ) : null}
    </div>
  )
}
