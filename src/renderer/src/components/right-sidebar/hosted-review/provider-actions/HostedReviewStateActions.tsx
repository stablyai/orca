import {
  ChevronDown,
  CircleDot,
  GitMerge,
  GitPullRequestArrow,
  GitPullRequestClosed,
  LoaderCircle,
  Trash2
} from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import {
  RIGHT_SIDEBAR_PRIMARY_BUTTON_LABEL_CLASS,
  RIGHT_SIDEBAR_SPLIT_ACTION_ROW_CLASS
} from '../../right-sidebar-primary-action-layout'

export function ActionTooltip(props: {
  disabled: boolean
  text?: string
  className?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className={cn('inline-flex', props.className, props.disabled && 'cursor-not-allowed')}
        >
          {props.children}
        </span>
      </TooltipTrigger>
      {props.disabled && props.text && (
        <TooltipContent side="bottom" sideOffset={4}>
          {props.text}
        </TooltipContent>
      )}
    </Tooltip>
  )
}

export function HostedReviewActionError({
  message
}: {
  message: string | null
}): React.JSX.Element | null {
  return message ? <div className="text-[10px] text-destructive break-words">{message}</div> : null
}

export function DraftReviewActions({
  shortLabel,
  reviewLabel,
  isGitLab,
  readying,
  stateUpdating,
  actionError,
  onMarkReadyForReview,
  onCloseReview
}: {
  shortLabel: string
  reviewLabel: string
  isGitLab: boolean
  readying: boolean
  stateUpdating: 'open' | 'closed' | null
  actionError: string | null
  onMarkReadyForReview: () => void
  onCloseReview: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const disabled = readying || stateUpdating !== null
  const ReadyIcon = isGitLab ? GitMerge : GitPullRequestArrow
  return (
    <div className="space-y-1.5">
      <div className={RIGHT_SIDEBAR_SPLIT_ACTION_ROW_CLASS}>
        <Button
          type="button"
          size="xs"
          className="min-w-0 rounded-r-none px-3 text-[11px] disabled:cursor-not-allowed"
          onClick={onMarkReadyForReview}
          disabled={disabled}
        >
          {readying ? (
            <LoaderCircle className="size-3.5 animate-spin" />
          ) : (
            <ReadyIcon className="size-3.5" />
          )}
          <span className={RIGHT_SIDEBAR_PRIMARY_BUTTON_LABEL_CLASS}>
            {readying
              ? t(
                  'auto.components.right.sidebar.HostedReviewActions.markingReady',
                  'Marking ready...'
                )
              : t(
                  'auto.components.right.sidebar.HostedReviewActions.markReady',
                  'Mark ready for review'
                )}
          </span>
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              size="xs"
              className="shrink-0 rounded-l-none border-l border-primary-foreground/20 px-1.5 disabled:cursor-not-allowed"
              disabled={disabled}
              aria-label={t(
                'auto.components.right.sidebar.HostedReviewActions.draftMoreActions',
                'More {{value0}} actions',
                { value0: reviewLabel }
              )}
            >
              {stateUpdating === 'closed' ? (
                <LoaderCircle className="size-3.5 animate-spin" />
              ) : (
                <ChevronDown className="size-3.5" />
              )}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuItem variant="destructive" onSelect={onCloseReview}>
              <GitPullRequestClosed className="size-3.5" />
              {t(
                'auto.components.right.sidebar.HostedReviewActions.closeReview',
                'Close {{review}}',
                { review: shortLabel }
              )}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <HostedReviewActionError message={actionError} />
    </div>
  )
}

export function ClosedReviewActions({
  shortLabel,
  stateUpdating,
  actionError,
  onReopenReview
}: {
  shortLabel: string
  stateUpdating: 'open' | 'closed' | null
  actionError: string | null
  onReopenReview: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex flex-col items-start gap-1.5">
      <Button
        type="button"
        variant="outline"
        size="xs"
        className="cursor-pointer text-[11px] hover:cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
        onClick={onReopenReview}
        disabled={stateUpdating !== null}
      >
        {stateUpdating === 'open' ? (
          <LoaderCircle className="size-3.5 animate-spin" />
        ) : (
          <CircleDot className="size-3.5" />
        )}
        {stateUpdating === 'open'
          ? t('auto.components.right.sidebar.HostedReviewActions.6645ac7dd1', 'Reopening...')
          : t('auto.components.right.sidebar.HostedReviewActions.3ce211ece6', 'Reopen {{value0}}', {
              value0: shortLabel
            })}
      </Button>
      <HostedReviewActionError message={actionError} />
    </div>
  )
}

export function MergedReviewActions({
  isMainWorktree,
  isDeletingWorktree,
  onDeleteWorktree,
  size = 'xs'
}: {
  isMainWorktree: boolean
  isDeletingWorktree: boolean
  onDeleteWorktree: () => void
  size?: 'xs' | 'toolbar'
}): React.JSX.Element {
  const t = useTranslate()
  const deleteLabel = isMainWorktree
    ? t('auto.components.sidebar.RemoveFolderDialog.b79b39d865', 'Remove Project')
    : t('auto.components.right.sidebar.HostedReviewActions.e4aca40024', 'Delete Workspace')
  return (
    <Button
      type="button"
      variant="outline"
      size={size}
      className="cursor-pointer border-destructive/30 text-destructive hover:bg-destructive/10 hover:text-destructive focus-visible:ring-destructive/20 disabled:cursor-not-allowed disabled:opacity-50"
      onClick={onDeleteWorktree}
      disabled={isDeletingWorktree}
    >
      {isDeletingWorktree ? (
        <LoaderCircle className="size-3.5 animate-spin" />
      ) : (
        <Trash2 className="size-3.5" />
      )}
      {isDeletingWorktree
        ? t('auto.components.right.sidebar.HostedReviewActions.eefd50457e', 'Deleting...')
        : deleteLabel}
    </Button>
  )
}

export function MergeQueueReviewActions(props: {
  position?: number | null
  canLeave: boolean
  disabled: boolean
  actionError: string | null
  onLeaveQueue: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="mt-3 space-y-1.5">
      <div className="flex min-h-7 items-center gap-2 text-xs text-foreground/85">
        <LoaderCircle className="size-3.5 shrink-0 animate-spin text-status-warning-text motion-reduce:animate-none" />
        <span className="min-w-0 truncate">
          <strong className="font-medium text-foreground">
            {t('pullRequestSidebar.inMergeQueue', 'In merge queue')}
          </strong>
          {props.position != null && (
            <span className="text-muted-foreground tabular-nums"> · #{props.position}</span>
          )}
        </span>
        <span className="flex-1" />
        {props.canLeave && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={props.disabled}
            onClick={props.onLeaveQueue}
          >
            {t('pullRequestSidebar.leaveQueue', 'Leave queue')}
          </Button>
        )}
      </div>
      <HostedReviewActionError message={props.actionError} />
    </div>
  )
}
