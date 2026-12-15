import React, { useCallback, useMemo, useState } from 'react'
import { Check, ChevronDown, GitMerge, LoaderCircle } from 'lucide-react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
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
import {
  presentGitHubPRMergeState,
  viewerMergeDeniedTooltip
} from '@/components/github/github-pr-merge-state'
import type {
  GitHubPRMergeMethod,
  PRInfo
} from '../../../../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { resolveGitHubPRMergeMethods } from '../../../../../../shared/github/pull-requests/merge/pull-request-merge-methods'
import { getPullRequestMergeMethodLabel } from '@/components/github/pull-request-confirmation-copy'
import {
  isGitHubPRStackMergeQueueRequired,
  resolveGitHubPRStackMergeDecision
} from '../../../../../../shared/github/pull-requests/merge/pull-request-stack-merge'
import { runWorktreeDelete } from '../../../sidebar/workspace-actions/deletion/delete-worktree-flow'
import { getDeleteStateForWorktreeHost } from '../../../sidebar/workspace-actions/deletion/worktree-delete-state-host-match'
import { presentGitLabMRMergeState } from './gitlab-mr-merge-state'
import {
  ActionTooltip,
  AiBlockerActionButton,
  ClosedReviewActions,
  DraftReviewActions,
  HostedReviewActionError,
  MergedReviewActions,
  MergeQueueReviewActions,
  type PullRequestPrimaryAiAction
} from './HostedReviewStateActions'
import { useHostedReviewActions, type HostedReviewActionInfo } from './use-hosted-review-actions'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { localizedHostedReviewCopy } from '@/i18n/hosted-review-localized-copy'
import { getGitHubPRStackMergeBlocker, getGitHubPRStackMergeScope } from './github-pr-stack-merge'

export type { PullRequestPrimaryAiAction }

export function useHostedReviewActionModel({
  review,
  githubPR,
  repo,
  worktree,
  onRefreshReview
}: {
  review: HostedReviewActionInfo
  githubPR?: PRInfo | null
  repo: Repo
  worktree: Worktree
  onRefreshReview: () => Promise<void>
}) {
  const t = useTranslate()
  const languageRevision = useUiLanguageRevision()
  const isDeletingWorktree = useAppStoreKey(
    'deleteStateByWorktreeId',
    (deleteStateByWorktreeId) =>
      getDeleteStateForWorktreeHost(worktree, deleteStateByWorktreeId)?.isDeleting ?? false
  )
  const isGitLab = review.provider === 'gitlab'
  const { shortLabel, reviewLabel } = localizedHostedReviewCopy(isGitLab ? 'gitlab' : 'github', t)
  const stackMergeScope = useMemo(
    () => (githubPR?.stack ? getGitHubPRStackMergeScope(githubPR.stack, review.number) : null),
    [githubPR?.stack, review.number]
  )
  const stackUsesMergeQueue = isGitHubPRStackMergeQueueRequired(
    review.mergeQueueRequired,
    githubPR?.mergeQueueRequired
  )
  const stackMergeLabel =
    stackMergeScope && stackUsesMergeQueue
      ? stackMergeScope.count === 1
        ? t(
            'auto.components.right.sidebar.HostedReviewActions.9a41a687b7',
            'Queue through #{{pr}} · {{count}} PR',
            { pr: review.number, count: stackMergeScope.count }
          )
        : t(
            'auto.components.right.sidebar.HostedReviewActions.38a1bccb14',
            'Queue through #{{pr}} · {{count}} PRs',
            { pr: review.number, count: stackMergeScope.count }
          )
      : stackMergeScope?.label
  const mergePresentation = useMemo(() => {
    if (isGitLab) {
      return { ...presentGitLabMRMergeState(review, t), autoMergeAction: null }
    }
    const presentation = presentGitHubPRMergeState(
      {
        ...githubPR,
        state: review.state,
        mergeable: review.mergeable,
        mergeStateStatus: review.mergeStateStatus,
        reviewDecision: review.reviewDecision,
        checksStatus: review.status,
        checksSummary: review.checksSummary,
        autoMergeEnabled: review.autoMergeEnabled,
        autoMergeAllowed: review.autoMergeAllowed,
        mergeQueueRequired: review.mergeQueueRequired
      },
      t
    )
    if (!githubPR?.stack || !stackMergeScope) {
      return presentation
    }
    const stackBlocker = getGitHubPRStackMergeBlocker(stackMergeScope, t)
    return {
      ...presentation,
      label: stackMergeLabel ?? stackMergeScope.label,
      tooltip:
        stackBlocker ??
        (githubPR.viewerCanMerge === false
          ? viewerMergeDeniedTooltip(t)
          : stackUsesMergeQueue
            ? t(
                'auto.components.right.sidebar.HostedReviewActions.3de88351c5',
                'GitHub will add this pull request and every pull request below it to the merge queue.'
              )
            : t(
                'auto.components.right.sidebar.HostedReviewActions.a32fe6dba6',
                'GitHub will merge this pull request and every pull request below it in the stack.'
              )),
      directMergeAvailable: resolveGitHubPRStackMergeDecision({
        stack: githubPR.stack,
        reviewMergeQueueRequired: review.mergeQueueRequired,
        stackMergeQueueRequired: githubPR.mergeQueueRequired,
        directMergeAvailable: presentation.directMergeAvailable,
        viewerCanMerge: githubPR.viewerCanMerge
      }).directMergeAvailable,
      autoMergeAction: null
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- translate() reads the UI language implicitly.
  }, [
    githubPR,
    isGitLab,
    review,
    stackMergeLabel,
    stackMergeScope,
    stackUsesMergeQueue,
    languageRevision,
    t
  ])
  const mergeMethods = useMemo(
    () => resolveGitHubPRMergeMethods(isGitLab ? null : (githubPR?.mergeMethodSettings ?? null)),
    [githubPR?.mergeMethodSettings, isGitLab]
  )
  const [chosen, setChosen] = useState<{ key: string; method: GitHubPRMergeMethod } | null>(null)
  const reviewKey = `${repo.id}:${review.provider}:${review.number}`
  const selectedMergeMethod =
    chosen?.key === reviewKey && mergeMethods.methods.includes(chosen.method)
      ? chosen.method
      : mergeMethods.defaultMethod
  const setSelectedMergeMethod = (method: GitHubPRMergeMethod) =>
    setChosen({ key: reviewKey, method })
  const hostedActions = useHostedReviewActions({
    review,
    githubPR,
    repo,
    isGitLab,
    shortLabel,
    reviewLabel,
    defaultMergeMethod: selectedMergeMethod,
    autoMergeAction: mergePresentation.autoMergeAction,
    onRefreshReview
  })
  const handleDeleteWorktree = useCallback(
    () =>
      runWorktreeDelete(worktree.id, worktree.hostId ? { expectedHostId: worktree.hostId } : {}),
    [worktree.hostId, worktree.id]
  )
  return {
    ...hostedActions,
    isGitLab,
    shortLabel,
    reviewLabel,
    stackMergeLabel,
    stackUsesMergeQueue: Boolean(stackMergeScope && stackUsesMergeQueue),
    mergePresentation,
    mergeMethods,
    selectedMergeMethod,
    setSelectedMergeMethod,
    isDeletingWorktree,
    handleDeleteWorktree
  }
}

export type HostedReviewActionModel = ReturnType<typeof useHostedReviewActionModel>

export function PullRequestPrimaryActionRow(props: {
  review: HostedReviewActionInfo
  worktree: Worktree
  actions: HostedReviewActionModel
  aiBlocker: PullRequestPrimaryAiAction | null
  hasPendingChecks: boolean
  hideDeleteWorkspace?: boolean
}): React.JSX.Element | null {
  const { review, worktree, actions, aiBlocker, hasPendingChecks, hideDeleteWorkspace } = props
  const t = useTranslate()
  const { mergePresentation, mergeMethods, selectedMergeMethod, setSelectedMergeMethod } = actions
  const menuDisabled = actions.merging || actions.stateUpdating !== null
  const aiButton = aiBlocker ? <AiBlockerActionButton action={aiBlocker} /> : null
  if (review.state !== 'open') {
    const content =
      review.state === 'merged' ? (
        hideDeleteWorkspace && !actions.actionError ? null : (
          <div className="flex flex-col items-start gap-1.5">
            {!hideDeleteWorkspace && (
              <MergedReviewActions
                isMainWorktree={worktree.isMainWorktree}
                isDeletingWorktree={actions.isDeletingWorktree}
                onDeleteWorktree={actions.handleDeleteWorktree}
              />
            )}
            <HostedReviewActionError message={actions.actionError} />
          </div>
        )
      ) : review.state === 'closed' ? (
        <ClosedReviewActions
          shortLabel={actions.shortLabel}
          stateUpdating={actions.stateUpdating}
          actionError={actions.actionError}
          onReopenReview={() => void actions.handleReopenReview()}
        />
      ) : review.state === 'draft' &&
        (review.provider === 'github' || review.provider === 'gitlab') ? (
        <DraftReviewActions
          isGitLab={actions.isGitLab}
          readying={actions.readying}
          stateUpdating={actions.stateUpdating}
          actionError={actions.actionError}
          leadingAction={aiButton}
          onMarkReadyForReview={() => void actions.handleMarkReadyForReview()}
        />
      ) : null
    return content ? <div className="mt-3">{content}</div> : null
  }
  if (!actions.isGitLab && review.mergeQueueRequired && review.autoMergeEnabled) {
    return (
      <MergeQueueReviewActions
        canLeave={Boolean(mergePresentation.autoMergeAction)}
        disabled={menuDisabled}
        actionError={actions.actionError}
        leadingAction={aiButton}
        onLeaveQueue={() => void actions.handleAutoMerge()}
      />
    )
  }

  const autoAction = mergePresentation.autoMergeAction
  const isQueueReady = Boolean(
    !actions.isGitLab &&
    review.mergeQueueRequired &&
    !review.autoMergeEnabled &&
    !hasPendingChecks &&
    autoAction &&
    review.mergeable !== 'CONFLICTING' &&
    !['REVIEW_REQUIRED', 'CHANGES_REQUESTED'].includes(review.reviewDecision ?? '') &&
    !['DIRTY', 'BEHIND', 'BLOCKED'].includes(review.mergeStateStatus ?? '')
  )
  const useGreenMerge =
    !aiBlocker && (isQueueReady || (mergePresentation.directMergeAvailable && !hasPendingChecks))
  const splitVariant = useGreenMerge ? 'merge' : 'outline'
  const useAutoMerge =
    isQueueReady ||
    (!aiBlocker &&
      Boolean(autoAction) &&
      (hasPendingChecks || !mergePresentation.directMergeAvailable))
  const mergeDisabled =
    menuDisabled ||
    (aiBlocker
      ? !mergePresentation.directMergeAvailable
      : !mergePresentation.directMergeAvailable && !autoAction)
  const mergeLabel = actions.merging
    ? t('auto.components.right.sidebar.HostedReviewActions.d2ca293f3d', 'Working...')
    : aiBlocker
      ? t('auto.components.github.pr.merge.state.bd4f27b50e', 'Merge')
      : useAutoMerge
        ? (autoAction?.label ?? mergePresentation.label)
        : mergePresentation.directMergeAvailable
          ? (actions.stackMergeLabel ?? getPullRequestMergeMethodLabel(selectedMergeMethod, t))
          : mergePresentation.label
  const showMethodItems = !actions.stackUsesMergeQueue
  const hasMenuItems = showMethodItems || Boolean(autoAction)
  const MergeIcon = actions.merging ? LoaderCircle : GitMerge
  const onPrimaryMerge = () =>
    useAutoMerge ? void actions.handleAutoMerge() : void actions.handleMerge(selectedMergeMethod)
  const spin = actions.merging && 'animate-spin motion-reduce:animate-none'

  return (
    <div className="mt-3 space-y-1.5">
      <TooltipProvider>
        <div className="flex items-center gap-2">
          {aiButton}
          <ButtonGroup className="min-w-0 max-w-full">
            <ActionTooltip
              disabled={mergeDisabled}
              text={mergePresentation.tooltip}
              className={cn(
                'inline-flex min-w-0 max-w-full',
                hasMenuItems && '[&>button]:rounded-r-none'
              )}
            >
              <Button
                type="button"
                variant={splitVariant}
                size="toolbar"
                disabled={mergeDisabled}
                className="min-w-0"
                onClick={onPrimaryMerge}
              >
                <MergeIcon className={cn('size-3.5', spin)} />
                <span className="truncate">{mergeLabel}</span>
              </Button>
            </ActionTooltip>
            {hasMenuItems && useGreenMerge && (
              <span
                aria-hidden
                className={cn(
                  'w-px shrink-0 self-stretch bg-workspace-status-review',
                  mergeDisabled && 'opacity-50'
                )}
              >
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
                  {showMethodItems && (
                    <>
                      <DropdownMenuLabel>
                        {t('pullRequestSidebar.mergeMethod', 'Merge method')}
                      </DropdownMenuLabel>
                      {mergeMethods.methods.map((method) => (
                        <DropdownMenuItem
                          key={method}
                          disabled={menuDisabled}
                          onSelect={() => setSelectedMergeMethod(method)}
                        >
                          <Check
                            className={cn('size-3', selectedMergeMethod !== method && 'invisible')}
                          />
                          {getPullRequestMergeMethodLabel(method, t)}
                        </DropdownMenuItem>
                      ))}
                    </>
                  )}
                  {autoAction && (
                    <>
                      {showMethodItems && <DropdownMenuSeparator />}
                      <DropdownMenuItem
                        disabled={menuDisabled}
                        onSelect={() => void actions.handleAutoMerge()}
                      >
                        <Check className={cn('size-3', !review.autoMergeEnabled && 'invisible')} />
                        {autoAction.label}
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </ButtonGroup>
        </div>
      </TooltipProvider>
      <HostedReviewActionError message={actions.actionError} />
    </div>
  )
}
