import React from 'react'
import {
  Check,
  ChevronDown,
  CircleDot,
  GitMerge,
  GitPullRequestArrow,
  LoaderCircle
} from 'lucide-react'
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
import type { CopyTranslate } from '../../../../../../shared/i18n/english-translate'
import { useTranslate } from '@/i18n/use-translate'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { HostedReviewActionModel } from './HostedReviewActions'
import type { HostedReviewActionInfo } from './use-hosted-review-actions'
import {
  ActionTooltip,
  AiBlockerActionButton,
  MergedReviewActions,
  shouldUseAutoMergePrimary,
  type PullRequestPrimaryAiAction
} from './HostedReviewStateActions'

export const PULL_REQUEST_HEADER_MAX_ACTION_CHARS = 16

export type PullRequestHeaderOverflowAction = {
  label: string
  disabled?: boolean
  icon?: React.ReactNode
  onSelect: () => void
  extraItems?: React.ReactNode
}

export function resolvePullRequestHeaderMergeAction(input: {
  merging: boolean
  directMergeAvailable: boolean
  autoMergeActionKind: 'enable' | 'disable' | null
  autoMergeTooltip?: string
  mergeTooltip: string
  isQueueReady: boolean
  hasAiBlocker: boolean
  mergeQueueRequired: boolean
  hasPendingChecks: boolean
  t?: CopyTranslate
}): { label: string; useAutoMerge: boolean; disabled: boolean; tooltip: string } {
  const t = input.t ?? ((_key: string, fallback: string) => fallback)
  const useAutoMerge =
    input.autoMergeActionKind === 'enable' &&
    shouldUseAutoMergePrimary('enable', {
      isQueueReady: input.isQueueReady,
      hasAi: input.hasAiBlocker,
      queueReq: input.mergeQueueRequired,
      pending: input.hasPendingChecks,
      directOk: input.directMergeAvailable
    })
  const label = input.merging
    ? t('pullRequestSidebar.merging', 'Merging…')
    : t('auto.components.github.pr.merge.state.bd4f27b50e', 'Merge')
  const disabled = !input.directMergeAvailable && !useAutoMerge
  const tooltip =
    input.autoMergeActionKind === 'disable' && !input.directMergeAvailable && input.autoMergeTooltip
      ? input.autoMergeTooltip
      : input.mergeTooltip
  return { label, useAutoMerge, disabled, tooltip }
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
      const reopenLabel =
        stateUpdating === 'open'
          ? t('auto.components.right.sidebar.HostedReviewActions.6645ac7dd1', 'Reopening...')
          : t('auto.components.right.sidebar.HostedReviewActions.3ce211ece6', 'Reopen {{value0}}', {
              value0: actions.shortLabel
            })
      const ReopenIcon = stateUpdating === 'open' ? LoaderCircle : CircleDot
      return {
        inlineActions: hideDeleteWorkspace ? null : (
          <MergedReviewActions
            isMainWorktree={worktree.isMainWorktree}
            isDeletingWorktree={actions.isDeletingWorktree}
            onDeleteWorktree={actions.handleDeleteWorktree}
          />
        ),
        overflowAction: {
          label: reopenLabel,
          disabled: stateUpdating !== null,
          icon: <ReopenIcon className={cn(stateUpdating === 'open' && 'animate-spin')} />,
          onSelect: () => void actions.handleReopenReview()
        },
        actionError
      }
    }
    if (
      review.state === 'draft' &&
      (review.provider === 'github' || review.provider === 'gitlab')
    ) {
      const readyLabel = readying
        ? t('auto.components.right.sidebar.HostedReviewActions.markingReady', 'Marking ready...')
        : t('pullRequestSidebar.readyForReview', 'Ready for review')
      const readyDis = readying || stateUpdating !== null
      const ReadyIcon = readying ? LoaderCircle : isGitLab ? GitMerge : GitPullRequestArrow
      const readyBtn = (
        <Button
          type="button"
          variant="default"
          size="toolbar"
          onClick={() => void actions.handleMarkReadyForReview()}
          disabled={readyDis}
        >
          <ReadyIcon className={cn('size-3.5', readying && 'animate-spin')} />
          {readyLabel}
        </Button>
      )
      return {
        inlineActions: aiButton ?? readyBtn,
        overflowAction: aiButton
          ? {
              label: readyLabel,
              disabled: readyDis,
              icon: <ReadyIcon className={cn(readying && 'animate-spin')} />,
              onSelect: () => void actions.handleMarkReadyForReview()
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
    const queueTitle = t('pullRequestSidebar.inMergeQueue', 'In merge queue')
    const queueSpinner = (
      <LoaderCircle className="size-3.5 shrink-0 animate-spin text-status-warning-text motion-reduce:animate-none" />
    )
    return {
      inlineActions: autoAction ? (
        <Button
          type="button"
          variant="outline"
          size="toolbar"
          disabled={menuDisabled}
          title={queueTitle}
          onClick={() => void actions.handleAutoMerge()}
        >
          {queueSpinner}
          <span>{t('pullRequestSidebar.leaveQueue', 'Leave queue')}</span>
        </Button>
      ) : (
        <span
          className="inline-flex h-7 shrink-0 items-center gap-1.5 text-xs font-medium text-muted-foreground"
          title={queueTitle}
        >
          {queueSpinner}
          <span>{t('pullRequestSidebar.queued', 'Queued')}</span>
        </span>
      ),
      overflowAction: null,
      actionError
    }
  }
  const isQueueReady =
    queueEligible && !review.autoMergeEnabled && !hasPendingChecks && Boolean(autoAction)
  const useGreenMerge = !aiBlocker && (isQueueReady || (directOk && !hasPendingChecks))
  const splitVariant = useGreenMerge ? 'merge' : 'outline'
  const resolvedMerge = resolvePullRequestHeaderMergeAction({
    merging: actions.merging,
    directMergeAvailable: directOk,
    autoMergeActionKind: autoAction?.kind ?? null,
    autoMergeTooltip: autoAction?.tooltip,
    mergeTooltip: mergePresentation.tooltip,
    isQueueReady,
    hasAiBlocker: Boolean(aiBlocker),
    mergeQueueRequired: Boolean(review.mergeQueueRequired),
    hasPendingChecks,
    t
  })
  const useAutoMerge = resolvedMerge.useAutoMerge
  const mergeDisabled = menuDisabled || resolvedMerge.disabled
  const mergeLabel = resolvedMerge.label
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
  const methodMenuItems = showMethodItems ? (
    <>
      <DropdownMenuLabel>{t('pullRequestSidebar.mergeMethod', 'Merge method')}</DropdownMenuLabel>
      {mergeMethods.methods.map((method) => (
        <DropdownMenuItem
          key={method}
          disabled={menuDisabled}
          onSelect={() => setSelectedMergeMethod(method)}
        >
          <Check className={cn('size-3', selectedMergeMethod !== method && 'invisible')} />
          {getPullRequestMergeMethodLabel(method, t)}
        </DropdownMenuItem>
      ))}
    </>
  ) : null
  const mergeMenuItems = (
    <>
      {methodMenuItems}
      {autoAction && showMethodItems && <DropdownMenuSeparator />}
      {autoAction && (
        <DropdownMenuItem disabled={menuDisabled} onSelect={() => void actions.handleAutoMerge()}>
          <Check className={cn('size-3', !review.autoMergeEnabled && 'invisible')} />
          {autoAction.label}
        </DropdownMenuItem>
      )}
    </>
  )
  const overflowExtraItems = hasMenuItems ? mergeMenuItems : undefined
  const mergeActionHint = !mergeDisabled
    ? useAutoMerge
      ? (autoAction?.label ?? autoAction?.tooltip)
      : actions.stackMergeLabel
    : undefined
  const mergeSplit = (
    <TooltipProvider>
      <ButtonGroup className="shrink-0">
        <ActionTooltip
          disabled={mergeDisabled}
          showEnabled={Boolean(mergeActionHint)}
          text={mergeDisabled ? resolvedMerge.tooltip : mergeActionHint}
          className={cn('inline-flex shrink-0', hasMenuItems && '[&>button]:rounded-r-none')}
        >
          <Button
            type="button"
            variant={splitVariant}
            size="toolbar"
            disabled={mergeDisabled}
            aria-description={mergeActionHint}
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
    inlineActions: aiButton ?? mergeSplit,
    // With an AI action in front, Merge moves to the menu only while it can run.
    overflowAction:
      aiButton && !mergeDisabled
        ? {
            label: mergeLabel,
            disabled: mergeDisabled,
            icon: <MergeIcon className={cn(spin)} />,
            onSelect: onPrimaryMerge,
            extraItems: overflowExtraItems ?? undefined
          }
        : null,
    actionError
  }
}
