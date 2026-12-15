import React from 'react'
import { Check, ChevronDown, GitMerge, GitPullRequestArrow, LoaderCircle } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator
} from '@/components/ui/dropdown-menu'
import { getPullRequestMergeMethodLabel } from '@/components/github/pull-request-confirmation-copy'
import { useTranslate } from '@/i18n/use-translate'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { HostedReviewActionModel } from './HostedReviewActions'
import type { HostedReviewActionInfo } from './use-hosted-review-actions'
import {
  ActionTooltip,
  AiBlockerActionButton,
  ClosedReviewActions,
  MergedReviewActions,
  shouldUseAutoMergePrimary,
  type PullRequestPrimaryAiAction
} from './HostedReviewStateActions'

export type PullRequestHeaderOverflowAction = {
  label: string
  disabled?: boolean
  icon?: React.ReactNode
  onSelect: () => void
  minWidth?: number
  extraItems?: React.ReactNode
}

export function usePullRequestHeaderActions(props: {
  review: HostedReviewActionInfo
  worktree: Worktree
  actions: HostedReviewActionModel
  aiBlocker: PullRequestPrimaryAiAction | null
  hasPendingChecks: boolean
  hideDeleteWorkspace?: boolean
}): {
  inlineActions: React.ReactNode
  overflowAction: PullRequestHeaderOverflowAction | null
  actionError: string | null
} {
  const { review, worktree, actions, aiBlocker, hasPendingChecks, hideDeleteWorkspace } = props
  const t = useTranslate()
  const { mergePresentation, mergeMethods, selectedMergeMethod, setSelectedMergeMethod } = actions
  const menuDisabled = actions.merging || actions.stateUpdating !== null
  const aiButton = aiBlocker ? <AiBlockerActionButton action={aiBlocker} /> : null
  const { isGitLab, readying, stateUpdating, actionError } = actions
  if (review.state !== 'open') {
    if (review.state === 'merged') {
      return {
        inlineActions: hideDeleteWorkspace ? null : (
          <MergedReviewActions
            isMainWorktree={worktree.isMainWorktree}
            isDeletingWorktree={actions.isDeletingWorktree}
            onDeleteWorktree={actions.handleDeleteWorktree}
          />
        ),
        overflowAction: null,
        actionError
      }
    }
    if (review.state === 'closed') {
      return {
        inlineActions: (
          <ClosedReviewActions
            shortLabel={actions.shortLabel}
            stateUpdating={stateUpdating}
            actionError={null}
            onReopenReview={() => void actions.handleReopenReview()}
          />
        ),
        overflowAction: null,
        actionError
      }
    }
    if (
      review.state === 'draft' &&
      (review.provider === 'github' || review.provider === 'gitlab')
    ) {
      const readyLabel = readying
        ? t('auto.components.right.sidebar.HostedReviewActions.markingReady', 'Marking ready...')
        : t('auto.components.right.sidebar.HostedReviewActions.markReady', 'Mark ready for review')
      const readyDis = readying || stateUpdating !== null
      const ReadyIcon = readying ? LoaderCircle : isGitLab ? GitMerge : GitPullRequestArrow
      const readyBtn = (
        <Button
          type="button"
          variant={aiButton ? 'outline' : 'default'}
          size="toolbar"
          onClick={() => void actions.handleMarkReadyForReview()}
          disabled={readyDis}
        >
          <ReadyIcon className={cn('size-3.5', readying && 'animate-spin')} />
          {readyLabel}
        </Button>
      )
      return {
        inlineActions: aiButton ? (
          <>
            {aiButton}
            <span className="hidden shrink-0 @[368px]:inline-flex">{readyBtn}</span>
          </>
        ) : (
          readyBtn
        ),
        overflowAction: aiButton
          ? {
              label: readyLabel,
              disabled: readyDis,
              icon: <ReadyIcon className={cn(readying && 'animate-spin')} />,
              onSelect: () => void actions.handleMarkReadyForReview(),
              minWidth: 400
            }
          : null,
        actionError
      }
    }
    return { inlineActions: null, overflowAction: null, actionError }
  }
  const queueBlocked =
    review.mergeable === 'CONFLICTING' ||
    ['REVIEW_REQUIRED', 'CHANGES_REQUESTED'].includes(review.reviewDecision ?? '') ||
    ['DIRTY', 'BEHIND', 'BLOCKED'].includes(review.mergeStateStatus ?? '')
  const queueEligible = !actions.isGitLab && Boolean(review.mergeQueueRequired) && !queueBlocked
  const autoAction = mergePresentation.autoMergeAction
  const directOk = mergePresentation.directMergeAvailable
  if (queueEligible && review.autoMergeEnabled && !aiBlocker && !directOk) {
    return {
      inlineActions: (
        <div className="flex shrink-0 items-center gap-1.5">
          <span className="inline-flex h-7 items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <LoaderCircle className="size-3.5 shrink-0 animate-spin text-status-warning-text motion-reduce:animate-none" />
            <span className="hidden @[288px]:inline">
              {t('pullRequestSidebar.inMergeQueue', 'In merge queue')}
            </span>
          </span>
          {autoAction && (
            <Button
              type="button"
              variant="outline"
              size="toolbar"
              disabled={menuDisabled}
              onClick={() => void actions.handleAutoMerge()}
            >
              {t('pullRequestSidebar.leaveQueue', 'Leave queue')}
            </Button>
          )}
        </div>
      ),
      overflowAction: null,
      actionError
    }
  }
  const isQueueReady =
    queueEligible && !review.autoMergeEnabled && !hasPendingChecks && Boolean(autoAction)
  const useGreenMerge = !aiBlocker && (isQueueReady || (directOk && !hasPendingChecks))
  const splitVariant = useGreenMerge ? 'merge' : 'outline'
  const useAutoMerge = shouldUseAutoMergePrimary(autoAction?.kind ?? null, {
    isQueueReady,
    hasAi: Boolean(aiBlocker),
    queueReq: Boolean(review.mergeQueueRequired),
    pending: hasPendingChecks,
    directOk
  })
  const mergeDisabled = menuDisabled || (!directOk && !useAutoMerge)
  const mergeLabel = actions.merging
    ? t('auto.components.right.sidebar.HostedReviewActions.d2ca293f3d', 'Working...')
    : useAutoMerge
      ? (autoAction?.label ?? mergePresentation.label)
      : aiBlocker
        ? t('auto.components.github.pr.merge.state.bd4f27b50e', 'Merge')
        : directOk
          ? (actions.stackMergeLabel ?? getPullRequestMergeMethodLabel(selectedMergeMethod, t))
          : mergePresentation.label
  const showMethodItems = !actions.stackUsesMergeQueue
  const hasMenuItems = showMethodItems || Boolean(autoAction)
  const MergeIcon = actions.merging ? LoaderCircle : GitMerge
  const onPrimaryMerge = () =>
    useAutoMerge ? void actions.handleAutoMerge() : void actions.handleMerge(selectedMergeMethod)
  const spin = actions.merging && 'animate-spin motion-reduce:animate-none'
  const divCls = cn(
    'w-px shrink-0 self-stretch bg-workspace-status-review',
    mergeDisabled && 'opacity-50'
  )
  const mergeMenuItems = (
    <>
      {showMethodItems && (
        <DropdownMenuLabel>{t('pullRequestSidebar.mergeMethod', 'Merge method')}</DropdownMenuLabel>
      )}
      {showMethodItems &&
        mergeMethods.methods.map((method) => (
          <DropdownMenuItem
            key={method}
            disabled={menuDisabled}
            onSelect={() => setSelectedMergeMethod(method)}
          >
            <Check className={cn('size-3', selectedMergeMethod !== method && 'invisible')} />
            {getPullRequestMergeMethodLabel(method, t)}
          </DropdownMenuItem>
        ))}
      {autoAction && showMethodItems && <DropdownMenuSeparator />}
      {autoAction && (
        <DropdownMenuItem disabled={menuDisabled} onSelect={() => void actions.handleAutoMerge()}>
          <Check className={cn('size-3', !review.autoMergeEnabled && 'invisible')} />
          {autoAction.label}
        </DropdownMenuItem>
      )}
    </>
  )
  const mergeSplit = (
    <TooltipProvider>
      <ButtonGroup className="shrink-0">
        <ActionTooltip
          disabled={mergeDisabled}
          text={mergePresentation.tooltip}
          className={cn('inline-flex shrink-0', hasMenuItems && '[&>button]:rounded-r-none')}
        >
          <Button
            type="button"
            variant={splitVariant}
            size="toolbar"
            disabled={mergeDisabled}
            onClick={onPrimaryMerge}
          >
            <MergeIcon className={cn('size-3.5', spin)} />
            <span>{mergeLabel}</span>
          </Button>
        </ActionTooltip>
        {hasMenuItems && useGreenMerge && (
          <span aria-hidden className={divCls}>
            <span className="block size-full bg-white/25" />
          </span>
        )}
        {hasMenuItems && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant={splitVariant}
                size="icon-toolbar"
                disabled={menuDisabled}
                aria-label={t('pullRequestSidebar.mergeOptions', 'Merge options')}
                className="shrink-0"
              >
                <ChevronDown className="size-3" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              {mergeMenuItems}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </ButtonGroup>
    </TooltipProvider>
  )
  return {
    inlineActions: aiButton ? (
      <>
        {aiButton}
        <div className="hidden shrink-0 @[288px]:inline-flex">{mergeSplit}</div>
      </>
    ) : (
      mergeSplit
    ),
    overflowAction: aiButton
      ? {
          label: mergeLabel,
          disabled: mergeDisabled,
          icon: <MergeIcon className={cn(spin)} />,
          onSelect: onPrimaryMerge,
          extraItems: hasMenuItems ? mergeMenuItems : undefined
        }
      : null,
    actionError
  }
}
