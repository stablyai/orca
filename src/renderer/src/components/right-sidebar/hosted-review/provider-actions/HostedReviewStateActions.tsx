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
import { FitButton, FitLabel, useIconOnlyHeaderAction } from './header-action-fit'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'

export type PullRequestPrimaryAiAction = {
  label: string
  /** The label without " with AI", for a narrow header. */
  shortLabel?: string
  busy: boolean
  disabled: boolean
  disabledReason?: string
  onClick: () => void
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
export const selectPullRequestAiActions = (
  resolve: MaybeAiAction,
  fix: MaybeAiAction,
  address: MaybeAiAction
) =>
  // One action per blocker, conflicts first: CI waits on them anyway.
  resolve && (canRunAi(resolve) || !canRunAi(fix)) ? resolve : fix || address || null

export function AiBlockerActionButton(p: { action: PullRequestPrimaryAiAction }) {
  const { action: a } = p
  const Icon = a.busy ? LoaderCircle : Sparkles
  const iconOnly = useIconOnlyHeaderAction()
  return (
    <TooltipProvider>
      <ActionTooltip
        disabled={a.disabled}
        showEnabled={iconOnly}
        text={a.disabled ? (a.disabledReason ?? (iconOnly ? a.label : undefined)) : a.label}
      >
        <Button
          type="button"
          variant="default"
          size={iconOnly ? 'icon-toolbar' : 'toolbar'}
          disabled={a.disabled}
          onClick={a.onClick}
        >
          <FitLabel
            icon={
              <Icon
                className={cn('size-3.5', a.busy && 'animate-spin motion-reduce:animate-none')}
              />
            }
            label={a.label}
            short={a.shortLabel}
          />
        </Button>
      </ActionTooltip>
    </TooltipProvider>
  )
}

/** ActionTooltip for a header action whose label can step down to an icon: it then names the action. */
export function HeaderActionTooltip(
  p: Omit<React.ComponentProps<typeof ActionTooltip>, 'showEnabled'> & {
    label: string
    hint?: string
  }
) {
  const iconOnly = useIconOnlyHeaderAction()
  const { label, hint, ...rest } = p
  return (
    <ActionTooltip
      {...rest}
      showEnabled={Boolean(hint) || iconOnly}
      text={p.disabled ? p.text : (hint ?? label)}
    />
  )
}

export function ActionTooltip(p: {
  disabled: boolean
  showEnabled?: boolean
  text?: string
  className?: string
  children: React.ReactNode
}) {
  const tip = (p.disabled || p.showEnabled) && p.text
  const cls = cn('inline-flex', p.className, p.disabled && 'cursor-not-allowed')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={p.disabled && tip ? 0 : undefined} className={cls}>
          {p.children}
        </span>
      </TooltipTrigger>
      {tip && (
        <TooltipContent side="bottom" sideOffset={4}>
          {p.text}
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
  return message ? <div className="text-xs text-destructive break-words">{message}</div> : null
}

export function DraftReviewActions(p: {
  isGitLab: boolean
  readying: boolean
  stateUpdating: 'open' | 'closed' | null
  actionError: string | null
  leadingAction?: React.ReactNode
  onMarkReadyForReview: () => void
}) {
  const t = useTranslate()
  const Icon = p.readying ? LoaderCircle : p.isGitLab ? GitMerge : GitPullRequestArrow
  const label = p.readying
    ? t('auto.components.right.sidebar.HostedReviewActions.markingReady', 'Marking ready...')
    : t('auto.components.right.sidebar.HostedReviewActions.markReady', 'Mark ready for review')
  const v = p.leadingAction ? 'outline' : 'default'
  const dis = p.readying || p.stateUpdating !== null
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        {p.leadingAction}
        <Button
          type="button"
          variant={v}
          size="toolbar"
          onClick={p.onMarkReadyForReview}
          disabled={dis}
        >
          <Icon className={cn('size-3.5', p.readying && 'animate-spin')} />
          {label}
        </Button>
      </div>
      <HostedReviewActionError message={p.actionError} />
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

/** Only workspaces the Git worktree delete flow owns; main checkouts and folder-project workspaces delete elsewhere. */
export function canDeleteReviewWorkspace(
  worktree: Pick<Worktree, 'isMainWorktree' | 'taskFolderRoot'>,
  repo: Pick<Repo, 'kind'>
): boolean {
  return !worktree.isMainWorktree && (Boolean(worktree.taskFolderRoot) || !isFolderRepo(repo))
}

export function MergedReviewActions({
  isDeletingWorktree,
  onDeleteWorktree
}: {
  isDeletingWorktree: boolean
  onDeleteWorktree: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const deleteLabel = isDeletingWorktree
    ? t('auto.components.right.sidebar.HostedReviewActions.eefd50457e', 'Deleting…')
    : t('auto.components.right.sidebar.HostedReviewActions.e4aca40024', 'Delete Workspace')
  return (
    <FitButton
      type="button"
      variant="destructive-chip"
      onClick={onDeleteWorktree}
      disabled={isDeletingWorktree}
      label={deleteLabel}
      icon={
        isDeletingWorktree ? (
          <LoaderCircle className="size-3.5 animate-spin" />
        ) : (
          <Trash2 className="size-3.5" />
        )
      }
    />
  )
}

export function MergeQueueReviewActions(p: {
  canLeave: boolean
  disabled: boolean
  actionError: string | null
  onLeaveQueue: () => void
}) {
  const t = useTranslate()
  const dis = p.disabled
  return (
    <div className="mt-3 space-y-2">
      <div className="flex min-h-7 items-center gap-2 text-xs text-foreground/85">
        <LoaderCircle className="size-3.5 shrink-0 animate-spin text-status-warning-text motion-reduce:animate-none" />
        <span className="min-w-0 flex-1 truncate font-medium text-foreground">
          {t('pullRequestSidebar.inMergeQueue', 'In merge queue')}
        </span>
        {p.canLeave && (
          <Button type="button" variant="outline" size="xs" disabled={dis} onClick={p.onLeaveQueue}>
            {t('pullRequestSidebar.leaveQueue', 'Leave queue')}
          </Button>
        )}
      </div>
      <HostedReviewActionError message={p.actionError} />
    </div>
  )
}
