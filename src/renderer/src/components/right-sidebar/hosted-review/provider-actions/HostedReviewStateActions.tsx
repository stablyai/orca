import {
  CircleDot,
  GitMerge,
  GitPullRequestArrow,
  LoaderCircle,
  Sparkles,
  Trash2
} from 'lucide-react'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

export type PullRequestPrimaryAiAction = {
  label: string
  busy: boolean
  disabled: boolean
  disabledReason?: string
  onClick: () => void
}

export function AiBlockerActionButton({ action }: { action: PullRequestPrimaryAiAction }) {
  const Icon = action.busy ? LoaderCircle : Sparkles
  return (
    <TooltipProvider>
      <ActionTooltip disabled={action.disabled} text={action.disabledReason}>
        <Button
          type="button"
          variant="default"
          size="toolbar"
          disabled={action.disabled}
          onClick={action.onClick}
        >
          <Icon
            className={cn('size-3.5', action.busy && 'animate-spin motion-reduce:animate-none')}
          />
          <span>{action.label}</span>
        </Button>
      </ActionTooltip>
    </TooltipProvider>
  )
}

export function ActionTooltip(props: {
  disabled: boolean
  text?: string
  className?: string
  children: React.ReactNode
}) {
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

export function HostedReviewActionError({ message }: { message: string | null }) {
  return message ? <div className="text-[10px] text-destructive break-words">{message}</div> : null
}

export function DraftReviewActions(props: {
  isGitLab: boolean
  readying: boolean
  stateUpdating: 'open' | 'closed' | null
  actionError: string | null
  leadingAction?: React.ReactNode
  onMarkReadyForReview: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const Icon = props.readying ? LoaderCircle : props.isGitLab ? GitMerge : GitPullRequestArrow
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        {props.leadingAction}
        <Button
          type="button"
          variant={props.leadingAction ? 'outline' : 'default'}
          size="toolbar"
          onClick={props.onMarkReadyForReview}
          disabled={props.readying || props.stateUpdating !== null}
        >
          <Icon className={cn('size-3.5', props.readying && 'animate-spin')} />
          {props.readying
            ? t(
                'auto.components.right.sidebar.HostedReviewActions.markingReady',
                'Marking ready...'
              )
            : t(
                'auto.components.right.sidebar.HostedReviewActions.markReady',
                'Mark ready for review'
              )}
        </Button>
      </div>
      <HostedReviewActionError message={props.actionError} />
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
        size="toolbar"
        className="cursor-pointer hover:cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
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
  onDeleteWorktree
}: {
  isMainWorktree: boolean
  isDeletingWorktree: boolean
  onDeleteWorktree: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const deleteLabel = isMainWorktree
    ? t('auto.components.sidebar.RemoveFolderDialog.b79b39d865', 'Remove Project')
    : t('auto.components.right.sidebar.HostedReviewActions.e4aca40024', 'Delete Workspace')
  return (
    <Button
      type="button"
      variant="outline"
      size="toolbar"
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
  canLeave: boolean
  disabled: boolean
  actionError: string | null
  leadingAction?: React.ReactNode
  onLeaveQueue: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="mt-3 space-y-2">
      {props.leadingAction}
      <div className="flex min-h-7 items-center gap-2 text-xs text-foreground/85">
        <LoaderCircle className="size-3.5 shrink-0 animate-spin text-status-warning-text motion-reduce:animate-none" />
        <span className="min-w-0 flex-1 truncate font-medium text-foreground">
          {t('pullRequestSidebar.inMergeQueue', 'In merge queue')}
        </span>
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
