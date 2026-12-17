import React, { useCallback, useMemo, useRef } from 'react'
import { LoaderCircle, GitMerge, ChevronDown, GitPullRequestClosed } from 'lucide-react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator
} from '@/components/ui/dropdown-menu'
import {
  presentGitHubPRMergeState,
  viewerMergeDeniedTooltip
} from '@/components/github/github-pr-merge-state'
import type { PRInfo } from '../../../../../../shared/github/pull-requests/pull-request-types'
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
  ClosedReviewActions,
  DraftReviewActions,
  HostedReviewActionError,
  MergedReviewActions
} from './HostedReviewStateActions'
import { useHostedReviewActions, type HostedReviewActionInfo } from './use-hosted-review-actions'
import {
  RIGHT_SIDEBAR_MERGE_PRIMARY_BUTTON_CLASS,
  RIGHT_SIDEBAR_PRIMARY_BUTTON_LABEL_CLASS,
  RIGHT_SIDEBAR_SPLIT_ACTION_ROW_CLASS
} from '../../right-sidebar-primary-action-layout'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { localizedHostedReviewCopy } from '@/i18n/hosted-review-localized-copy'
import { getGitHubPRStackMergeBlocker, getGitHubPRStackMergeScope } from './github-pr-stack-merge'
import { useGitHubPRMergeabilityRecheck } from '@/components/github/use-github-pr-mergeability-recheck'
import { getTaskPageRepoSourceContext } from '@/lib/work-items/task-repo-source-context'

export default function HostedReviewActions({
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
}): React.JSX.Element | null {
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
  const mergeActionRowRef = useRef<HTMLDivElement>(null)
  const githubMergeInput = useMemo(
    () =>
      isGitLab
        ? null
        : {
            ...githubPR,
            state: review.state,
            mergeable: review.mergeable,
            mergeableUnreported: review.mergeableUnreported,
            mergeStateStatus: review.mergeStateStatus,
            reviewDecision: review.reviewDecision,
            checksStatus: review.status,
            checksSummary: review.checksSummary,
            autoMergeEnabled: review.autoMergeEnabled,
            autoMergeAllowed: review.autoMergeAllowed,
            mergeQueueRequired: review.mergeQueueRequired
          },
    [githubPR, isGitLab, review]
  )
  const mergeabilityTarget = useMemo(
    () =>
      review.provider === 'github' && githubPR?.url
        ? {
            url: githubPR.url,
            repoPath: repo.path,
            repoId: repo.id,
            sourceContext: getTaskPageRepoSourceContext(repo, 'github')
          }
        : null,
    [githubPR?.url, repo, review.provider]
  )
  const rechecked = useGitHubPRMergeabilityRecheck(
    githubMergeInput,
    mergeabilityTarget,
    mergeActionRowRef
  )
  const mergePresentation = useMemo(() => {
    if (!githubMergeInput) {
      return { ...presentGitLabMRMergeState(review, t), autoMergeAction: null, checking: false }
    }
    const presentation = presentGitHubPRMergeState({ ...githubMergeInput, ...rechecked }, t)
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
    githubMergeInput,
    rechecked,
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
  const {
    merging,
    readying,
    stateUpdating,
    actionError,
    handleMerge,
    handleAutoMerge,
    handleMarkReadyForReview,
    handleCloseReview,
    handleReopenReview
  } = useHostedReviewActions({
    review,
    githubPR,
    repo,
    isGitLab,
    shortLabel,
    reviewLabel,
    defaultMergeMethod: mergeMethods.defaultMethod,
    autoMergeAction: mergePresentation.autoMergeAction,
    onRefreshReview
  })
  const isUpdatingReviewState = stateUpdating !== null
  const primaryMergeDisabled =
    merging ||
    isUpdatingReviewState ||
    (!mergePresentation.directMergeAvailable && !mergePresentation.autoMergeAction)
  const directMergeDisabled =
    merging || isUpdatingReviewState || !mergePresentation.directMergeAvailable
  const menuDisabled = merging || isUpdatingReviewState

  const handleDeleteWorktree = useCallback(() => {
    // Share the delete funnel so skip-confirm, main-worktree, and child-workspace safeguards cannot drift.
    runWorktreeDelete(worktree.id, worktree.hostId ? { expectedHostId: worktree.hostId } : {})
  }, [worktree.hostId, worktree.id])

  if (review.state === 'draft' && (review.provider === 'github' || review.provider === 'gitlab')) {
    return (
      <DraftReviewActions
        shortLabel={shortLabel}
        reviewLabel={reviewLabel}
        isGitLab={isGitLab}
        readying={readying}
        stateUpdating={stateUpdating}
        actionError={actionError}
        onMarkReadyForReview={() => void handleMarkReadyForReview()}
        onCloseReview={() => void handleCloseReview()}
      />
    )
  }

  if (review.state === 'open') {
    return (
      <div className="space-y-1.5">
        <TooltipProvider>
          <div
            ref={mergeActionRowRef}
            className={cn(RIGHT_SIDEBAR_SPLIT_ACTION_ROW_CLASS, '[&_[data-checking]]:opacity-50')}
          >
            <Tooltip>
              <TooltipTrigger asChild>
                {/* The span receives tooltip pointer events when the merge button is disabled. */}
                <span
                  className={cn(
                    'inline-flex min-w-0 max-w-full shrink',
                    primaryMergeDisabled && 'cursor-not-allowed'
                  )}
                >
                  <Button
                    type="button"
                    size="xs"
                    className={cn(
                      'rounded-r-none px-3 text-[11px]',
                      RIGHT_SIDEBAR_MERGE_PRIMARY_BUTTON_CLASS,
                      'bg-green-600 text-white hover:bg-green-700',
                      'disabled:opacity-50 disabled:cursor-not-allowed'
                    )}
                    onClick={() =>
                      mergePresentation.autoMergeAction && !mergePresentation.directMergeAvailable
                        ? void handleAutoMerge()
                        : void handleMerge(mergeMethods.defaultMethod)
                    }
                    disabled={primaryMergeDisabled}
                  >
                    {merging ? (
                      <LoaderCircle className="size-3.5 animate-spin" />
                    ) : (
                      <GitMerge className="size-3.5" />
                    )}
                    <span className={RIGHT_SIDEBAR_PRIMARY_BUTTON_LABEL_CLASS}>
                      {merging
                        ? stackMergeScope
                          ? stackUsesMergeQueue
                            ? t(
                                'auto.components.right.sidebar.HostedReviewActions.73e0e1819d',
                                'Queueing stack...'
                              )
                            : t(
                                'auto.components.right.sidebar.HostedReviewActions.e555a41d32',
                                'Merging stack...'
                              )
                          : t(
                              'auto.components.right.sidebar.HostedReviewActions.d2ca293f3d',
                              'Working...'
                            )
                        : mergePresentation.directMergeAvailable
                          ? (stackMergeLabel ??
                            getPullRequestMergeMethodLabel(mergeMethods.defaultMethod, t))
                          : (mergePresentation.autoMergeAction?.label ?? mergePresentation.label)}
                    </span>
                  </Button>
                </span>
              </TooltipTrigger>
              {primaryMergeDisabled && (
                <TooltipContent side="bottom" sideOffset={4}>
                  {mergePresentation.tooltip}
                </TooltipContent>
              )}
            </Tooltip>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  size="xs"
                  className={cn(
                    'rounded-l-none border-l border-green-700/50 px-1.5 shrink-0',
                    'bg-green-600 text-white hover:bg-green-700',
                    'disabled:opacity-50 disabled:cursor-not-allowed'
                  )}
                  // While checking, the chevron still opens the menu but reads as part of the dimmed control.
                  data-checking={mergePresentation.checking || undefined}
                  disabled={menuDisabled}
                  aria-label={t(
                    'auto.components.right.sidebar.HostedReviewActions.2bfaf4379c',
                    'More {{value0}} actions',
                    { value0: reviewLabel }
                  )}
                  title={t(
                    'auto.components.right.sidebar.HostedReviewActions.9845a71e17',
                    'More actions'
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
                {mergePresentation.autoMergeAction && (
                  <>
                    <DropdownMenuItem
                      disabled={menuDisabled}
                      onSelect={() => void handleAutoMerge()}
                    >
                      <GitMerge className="size-3.5" />
                      {mergePresentation.autoMergeAction.label}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                  </>
                )}
                {(!stackMergeScope || !stackUsesMergeQueue) &&
                  mergeMethods.methods.map((method) => (
                    <DropdownMenuItem
                      key={method}
                      disabled={directMergeDisabled}
                      onSelect={() => void handleMerge(method)}
                    >
                      <GitMerge className="size-3.5" />
                      {getPullRequestMergeMethodLabel(method, t)}
                    </DropdownMenuItem>
                  ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  disabled={menuDisabled}
                  onSelect={() => void handleCloseReview()}
                >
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
        </TooltipProvider>
        <HostedReviewActionError message={actionError} />
      </div>
    )
  }

  if (review.state === 'closed') {
    return (
      <ClosedReviewActions
        shortLabel={shortLabel}
        stateUpdating={stateUpdating}
        actionError={actionError}
        onReopenReview={() => void handleReopenReview()}
      />
    )
  }
  if (review.state === 'merged') {
    // Why: a merge can report failure yet land; the reread then shows merged and the write's error must stay visible.
    return (
      <div className="flex flex-col items-start gap-1.5">
        <MergedReviewActions
          isMainWorktree={worktree.isMainWorktree}
          isDeletingWorktree={isDeletingWorktree}
          onDeleteWorktree={handleDeleteWorktree}
        />
        <HostedReviewActionError message={actionError} />
      </div>
    )
  }

  return null
}
