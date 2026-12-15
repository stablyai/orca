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
  secondary?: PullRequestPrimaryAiAction
}

type MaybeAiAction = PullRequestPrimaryAiAction | false | null | undefined
const canRunAi = (a: MaybeAiAction): a is PullRequestPrimaryAiAction =>
  Boolean(a && (!a.disabled || a.busy))
export const shouldUseAutoMergePrimary = (
  autoKind: 'enable' | 'disable' | null,
  f: Record<'isQueueReady' | 'hasAi' | 'queueReq' | 'pending' | 'directOk', boolean>
): boolean =>
  f.isQueueReady ||
  Boolean(
    autoKind &&
    (!f.directOk || autoKind === 'enable') &&
    (f.hasAi ? f.queueReq : !f.directOk || f.pending)
  )
export const selectPullRequestAiAction = (
  resolve: MaybeAiAction,
  fix: MaybeAiAction,
  address: MaybeAiAction
): PullRequestPrimaryAiAction | null =>
  resolve && (canRunAi(resolve) || !canRunAi(fix))
    ? canRunAi(fix)
      ? { ...resolve, secondary: fix }
      : resolve
    : fix || address || null

export function AiBlockerActionButton({ action }: { action: PullRequestPrimaryAiAction }) {
  const items = action.secondary ? [action, action.secondary] : [action]
  return (
    <TooltipProvider>
      {items.map((item, idx) => {
        const Icon = item.busy ? LoaderCircle : Sparkles
        const spin = item.busy && 'animate-spin motion-reduce:animate-none'
        return (
          <ActionTooltip key={item.label} disabled={item.disabled} text={item.disabledReason}>
            <Button
              type="button"
              variant={idx === 0 ? 'default' : 'outline'}
              size="toolbar"
              disabled={item.disabled}
              onClick={item.onClick}
            >
              <Icon className={cn('size-3.5', spin)} />
              <span>{item.label}</span>
            </Button>
          </ActionTooltip>
        )
      })}
    </TooltipProvider>
  )
}

export function ActionTooltip({
  disabled,
  text,
  className,
  children
}: {
  disabled: boolean
  text?: string
  className?: string
  children: React.ReactNode
}) {
  const tip = disabled && text
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={tip ? 0 : undefined}
          className={cn('inline-flex', className, disabled && 'cursor-not-allowed')}
        >
          {children}
        </span>
      </TooltipTrigger>
      {tip && (
        <TooltipContent side="bottom" sideOffset={4}>
          {text}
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
  const label = props.readying
    ? t('auto.components.right.sidebar.HostedReviewActions.markingReady', 'Marking ready...')
    : t('auto.components.right.sidebar.HostedReviewActions.markReady', 'Mark ready for review')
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
          {label}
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
        className="cursor-pointer"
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
      variant="destructive-chip"
      size="toolbar"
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
  onLeaveQueue: () => void
}) {
  const t = useTranslate()
  return (
    <div className="mt-3 space-y-2">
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
