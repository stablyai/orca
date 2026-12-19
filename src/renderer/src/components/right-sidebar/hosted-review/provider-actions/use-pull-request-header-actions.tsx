import React from 'react'
import { Check, ChevronDown, GitMerge, GitPullRequestArrow, LoaderCircle } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { SkeletonBar } from '@/components/ui/skeleton-bar'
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
  usePullRequestHeaderStatusItems,
  type PullRequestHeaderAccess
} from './use-pull-request-header-status-items'
import {
  HeaderActionTooltip,
  AiBlockerActionButton,
  MergedReviewActions,
  shouldUseAutoMergePrimary,
  type PullRequestPrimaryAiAction
} from './HostedReviewStateActions'
import { usePullRequestActionTracker } from '../../checks-panel/pull-request-sidebar-telemetry'

export const PULL_REQUEST_HEADER_MAX_ACTION_CHARS = 16

/** ⋯ groups: leading holds what a displaced primary would have offered; trailing holds Reopen. */
export type PullRequestHeaderOverflow = {
  leading: React.ReactNode
  trailing: React.ReactNode
  busy: boolean
}

const SPIN = 'animate-spin motion-reduce:animate-none'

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
  access: PullRequestHeaderAccess | null
  /** Comments decide between Merge and Resolve comments once changes are requested. */
  commentsPending?: boolean
}): {
  inlineActions: React.ReactNode
  overflow: PullRequestHeaderOverflow | null
  actionError: string | null
} {
  const { review, actions, aiBlocker, hasPendingChecks, hideDeleteWorkspace } = props
  const t = useTranslate()
  const trackAction = usePullRequestActionTracker(review.provider)
  const queueBlocked =
    review.mergeable === 'CONFLICTING' ||
    ['REVIEW_REQUIRED', 'CHANGES_REQUESTED'].includes(review.reviewDecision ?? '') ||
    ['DIRTY', 'BEHIND', 'BLOCKED'].includes(review.mergeStateStatus ?? '')
  const queueEligible = !actions.isGitLab && Boolean(review.mergeQueueRequired) && !queueBlocked
  const autoAction = actions.mergePresentation.autoMergeAction
  const directOk = actions.mergePresentation.directMergeAvailable
  const statusPlacement =
    review.state === 'closed' ||
    Boolean(aiBlocker) ||
    (review.state === 'open' && queueEligible && review.autoMergeEnabled && !directOk)
      ? 'overflow_menu'
      : 'header'
  const statusItems = usePullRequestHeaderStatusItems(
    review,
    actions,
    props.access,
    statusPlacement
  )
  const statusBusy = actions.statusPending !== null
  const inOverflow = (leading: React.ReactNode, trailing: React.ReactNode = null) =>
    leading || trailing ? { leading, trailing, busy: statusBusy } : null
  const statusChevron = statusBusy ? (
    <LoaderCircle className={cn('size-3', SPIN)} />
  ) : (
    <ChevronDown className="size-3" />
  )
  const { mergePresentation, mergeMethods, selectedMergeMethod, setSelectedMergeMethod } = actions
  const menuDisabled =
    actions.merging ||
    actions.writing ||
    actions.stateUpdating !== null ||
    actions.statusPending !== null
  const aiButton = aiBlocker ? <AiBlockerActionButton action={aiBlocker} /> : null
  const { isGitLab, readying, stateUpdating, actionError } = actions
  if (review.state !== 'open') {
    const deleteAction =
      !hideDeleteWorkspace && actions.canDeleteWorkspace ? (
        <MergedReviewActions
          isDeletingWorktree={actions.isDeletingWorktree}
          onDeleteWorktree={() => (
            trackAction('delete_workspace', 'header'),
            actions.handleDeleteWorktree()
          )}
        />
      ) : null
    if (review.state === 'merged') {
      return { inlineActions: deleteAction, overflow: null, actionError }
    }
    if (review.state === 'closed') {
      return {
        inlineActions: deleteAction,
        overflow: inOverflow(null, statusItems.length > 0 ? statusItems : null),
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
      const readyDis =
        readying || actions.writing || stateUpdating !== null || actions.statusPending !== null
      const ReadyIcon = readying ? LoaderCircle : isGitLab ? GitMerge : GitPullRequestArrow
      const onReady = (placement: 'header' | 'overflow_menu') => (
        trackAction('mark_ready', placement),
        void actions.handleMarkReadyForReview()
      )
      const readyIcon = <ReadyIcon className={cn('size-3.5', readying && SPIN)} />
      if (aiButton) {
        const readyItem = (
          <DropdownMenuItem
            key="ready"
            disabled={readyDis}
            onSelect={() => onReady('overflow_menu')}
          >
            {readyIcon}
            {readyLabel}
          </DropdownMenuItem>
        )
        return {
          inlineActions: aiButton,
          overflow: inOverflow([readyItem, ...statusItems]),
          actionError
        }
      }
      const readyBtn = (
        <Button
          type="button"
          variant="default"
          size="toolbar"
          className="flex-1"
          onClick={() => onReady('header')}
          disabled={readyDis}
        >
          {readyIcon}
          {readyLabel}
        </Button>
      )
      // Keep the split shape while access decides its menu, so the label never moves.
      const menuPending = statusItems.length === 0 && Boolean(props.access?.loading)
      const readySplit = (statusItems.length > 0 || menuPending) && (
        <ButtonGroup className="flex-1">
          {readyBtn}
          <span
            aria-hidden
            className={cn('w-px shrink-0 self-stretch bg-primary', readyDis && 'opacity-50')}
          >
            <span className="block size-full bg-primary-foreground/20" />
          </span>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="default"
                size="icon-toolbar"
                disabled={readyDis || menuPending}
                aria-label={t('pullRequestSidebar.readyOptions', 'Ready for review options')}
                className="shrink-0"
              >
                {statusChevron}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              {statusItems}
            </DropdownMenuContent>
          </DropdownMenu>
        </ButtonGroup>
      )
      return { inlineActions: readySplit || readyBtn, overflow: null, actionError }
    }
    return { inlineActions: null, overflow: null, actionError }
  }
  if (props.commentsPending && review.reviewDecision === 'CHANGES_REQUESTED' && !aiBlocker) {
    return {
      inlineActions: <SkeletonBar tone="muted" shape="button" className="h-7 flex-1" />,
      overflow: null,
      actionError
    }
  }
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
          className="flex-1"
          disabled={menuDisabled}
          onClick={() => (trackAction('auto_merge', 'header'), void actions.handleAutoMerge())}
        >
          {queueSpinner}
          {t('pullRequestSidebar.leaveQueue', 'Leave queue')}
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
      overflow: inOverflow(statusItems.length > 0 ? statusItems : null),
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
  const hasMenuItems = showMethodItems || Boolean(autoAction) || statusItems.length > 0
  const MergeIcon = actions.merging ? LoaderCircle : GitMerge
  const onPrimaryMerge = (placement: 'header' | 'overflow_menu') =>
    useAutoMerge
      ? (trackAction('auto_merge', placement), void actions.handleAutoMerge())
      : (trackAction('merge', placement, selectedMergeMethod),
        void actions.handleMerge(selectedMergeMethod))
  const spin = actions.merging && SPIN
  const divCls = cn(
    'w-px shrink-0 self-stretch bg-workspace-status-review',
    mergeDisabled && 'opacity-50'
  )
  const renderMergeMenuItems = (placement: 'header' | 'overflow_menu') => (
    <>
      {showMethodItems ? (
        <>
          <DropdownMenuLabel>
            {t('pullRequestSidebar.mergeMethod', 'Merge method')}
          </DropdownMenuLabel>
          {mergeMethods.methods.map((method) => (
            <DropdownMenuItem
              key={method}
              disabled={menuDisabled}
              onSelect={() => {
                if (method !== selectedMergeMethod) {
                  trackAction('merge_method_changed', placement, method)
                }
                setSelectedMergeMethod(method)
              }}
            >
              <Check className={cn('size-3', selectedMergeMethod !== method && 'invisible')} />
              {getPullRequestMergeMethodLabel(method, t)}
            </DropdownMenuItem>
          ))}
        </>
      ) : null}
      {autoAction && showMethodItems && <DropdownMenuSeparator />}
      {autoAction && (
        <DropdownMenuItem
          disabled={menuDisabled}
          onSelect={() => (trackAction('auto_merge', placement), void actions.handleAutoMerge())}
        >
          <Check className={cn('size-3', !review.autoMergeEnabled && 'invisible')} />
          {autoAction.label}
        </DropdownMenuItem>
      )}
      {(showMethodItems || autoAction) && statusItems.length > 0 && <DropdownMenuSeparator />}
      {statusItems}
    </>
  )
  const mergeActionHint = !mergeDisabled
    ? useAutoMerge
      ? (autoAction?.label ?? autoAction?.tooltip)
      : actions.stackMergeLabel
    : undefined
  const mergeSplit = (
    <TooltipProvider>
      <ButtonGroup className="flex-1">
        <HeaderActionTooltip
          disabled={mergeDisabled}
          label={mergeLabel}
          hint={mergeActionHint}
          text={resolvedMerge.tooltip}
          className={cn('flex-1', hasMenuItems && '[&>button]:rounded-r-none')}
        >
          <Button
            type="button"
            variant={splitVariant}
            size="toolbar"
            className="w-full"
            disabled={mergeDisabled}
            aria-description={mergeActionHint}
            onClick={() => onPrimaryMerge('header')}
          >
            <MergeIcon className={cn('size-3.5', spin)} />
            {mergeLabel}
          </Button>
        </HeaderActionTooltip>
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
                {statusChevron}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              {renderMergeMenuItems('header')}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </ButtonGroup>
    </TooltipProvider>
  )
  if (!aiButton) {
    return { inlineActions: mergeSplit, overflow: null, actionError }
  }
  const displacedMerge = (
    <>
      <DropdownMenuItem disabled={mergeDisabled} onSelect={() => onPrimaryMerge('overflow_menu')}>
        <MergeIcon className={cn(spin)} />
        {mergeLabel}
      </DropdownMenuItem>
      {renderMergeMenuItems('overflow_menu')}
    </>
  )
  return { inlineActions: aiButton, overflow: inOverflow(displacedMerge), actionError }
}
