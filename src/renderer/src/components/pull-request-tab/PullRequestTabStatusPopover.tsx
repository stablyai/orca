import React, { useState } from 'react'
import {
  CircleCheck,
  CircleDashed,
  CircleDot,
  CircleX,
  GitPullRequestArrow,
  GitPullRequestClosed,
  LoaderCircle,
  Trash2
} from 'lucide-react'
import { SpinnerFrame } from '@/components/ui/LoadingSpinner'
import { useAppStore } from '@/store/index'
import { useHostedReviewActions } from '@/components/right-sidebar/hosted-review/provider-actions/use-hosted-review-actions'
import { runWorktreeDelete } from '@/components/sidebar/workspace-actions/deletion/delete-worktree-flow'
import { getDeleteStateForWorktreeHost } from '@/components/sidebar/workspace-actions/deletion/worktree-delete-state-host-match'
import type { ChecksPanelActiveContentModel } from '@/components/right-sidebar/checks-panel/presentation/active-content-props'
import {
  getProviderChecksOutcome,
  summarizeProviderChecks
} from '../../../../shared/source-control/checks/provider-check-summary'
import { isBrokenCheck } from '../../../../shared/source-control/checks/pr-checks-fix-prompt'
import { localizedHostedReviewCopy } from '@/i18n/hosted-review-localized-copy'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { HostedReviewInfo } from '../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { Repo } from '../../../../shared/repository/repo-types'
import { PullRequestTabBranchPopover } from './PullRequestTabBranchPopover'
import { getReviewDecisionLabel, ReviewStateIcon } from './review-state-icon'

const MENU_ITEM =
  'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent disabled:opacity-50'

export type PullRequestTabChecksOutcome = ReturnType<typeof getProviderChecksOutcome>

export function getPullRequestTabChecksSummary(
  model: ChecksPanelActiveContentModel,
  activeReview: HostedReviewInfo
) {
  const { checks, gitLabPipelineCheck } = model
  const checksSummary =
    checks.length > 0
      ? summarizeProviderChecks(checks)
      : (activeReview.checksSummary ??
        (gitLabPipelineCheck ? summarizeProviderChecks([gitLabPipelineCheck]) : null))

  const pipelineFailed = gitLabPipelineCheck ? isBrokenCheck(gitLabPipelineCheck) : false
  const failingCount = checksSummary
    ? Math.max(0, checksSummary.failed - (checksSummary.cancelled ?? 0))
    : 0
  const pendingCount = checksSummary?.pending ?? 0
  const passedCount = checksSummary?.passed ?? 0
  const checksOutcome: PullRequestTabChecksOutcome = pipelineFailed
    ? 'failure'
    : checksSummary
      ? getProviderChecksOutcome(checksSummary)
      : activeReview.status === 'failure' ||
          activeReview.status === 'pending' ||
          activeReview.status === 'success'
        ? activeReview.status
        : 'neutral'

  return { checksSummary, failingCount, pendingCount, passedCount, checksOutcome }
}

export function ChecksOutcomeIcon({
  outcome
}: {
  outcome: PullRequestTabChecksOutcome
}): React.JSX.Element {
  if (outcome === 'failure') {
    return <CircleX className="size-3.5 shrink-0 text-destructive" />
  }
  if (outcome === 'pending') {
    return (
      <SpinnerFrame>
        <LoaderCircle className="block size-3.5 text-status-warning" />
      </SpinnerFrame>
    )
  }
  if (outcome === 'success') {
    return <CircleCheck className="size-3.5 shrink-0 text-status-success" />
  }
  return <CircleDashed className="size-3.5 shrink-0 text-muted-foreground" />
}

export type PullRequestTabStatusItem = {
  key: string
  label: string
  icon: React.ReactNode
  disabled: boolean
  destructive?: boolean
  onClick: () => void
}

export function usePullRequestTabStatusMenu(
  model: ChecksPanelActiveContentModel,
  activeReview: HostedReviewInfo,
  repo: Repo
) {
  const t = useTranslate()
  const [statusOpen, setStatusOpen] = useState(false)
  const { activeConflictReview, activeWorktree, pr } = model
  const isDeletingWorktree = useAppStore((s) =>
    activeWorktree
      ? (getDeleteStateForWorktreeHost(activeWorktree, s.deleteStateByWorktreeId)?.isDeleting ??
        false)
      : false
  )
  const isGitLab = activeReview.provider === 'gitlab'
  const { shortLabel, reviewLabel } = localizedHostedReviewCopy(isGitLab ? 'gitlab' : 'github', t)
  const reviewActions = useHostedReviewActions({
    review: activeReview,
    githubPR: pr,
    repo,
    isGitLab,
    shortLabel,
    reviewLabel,
    defaultMergeMethod: 'squash',
    autoMergeAction: null,
    onRefreshReview: model.refreshHostedReviewAfterMutation
  })

  const stack = activeReview.provider === 'github' ? pr?.stack : undefined
  const showBranchRow = activeReview.state !== 'merged' || Boolean(stack)
  const secondaryStatus =
    activeReview.state === 'merged'
      ? activeReview.baseRefName
        ? t('pullRequestTab.status.mergedInto', 'Merged into {{base}}', {
            base: activeReview.baseRefName
          })
        : null
      : activeConflictReview
        ? t('pullRequestTab.status.conflicts', 'Conflicts')
        : getReviewDecisionLabel(activeReview.reviewDecision, t)

  const canActOnState = Boolean(
    repo &&
    (activeReview.provider === 'github' || activeReview.provider === 'gitlab') &&
    (activeReview.state !== 'merged' || activeWorktree)
  )
  const stateBusy = reviewActions.readying || reviewActions.stateUpdating !== null
  const runStateAction = (fn: () => Promise<void>) => () => {
    setStatusOpen(false)
    void fn()
  }

  const statusItems: PullRequestTabStatusItem[] = []
  if (canActOnState) {
    if (activeReview.state === 'draft') {
      statusItems.push({
        key: 'ready',
        disabled: stateBusy,
        onClick: runStateAction(reviewActions.handleMarkReadyForReview),
        icon: <GitPullRequestArrow className="size-3.5 text-status-success" />,
        label: t(
          'auto.components.right.sidebar.HostedReviewActions.markReady',
          'Mark ready for review'
        )
      })
    }
    if (activeReview.state === 'draft' || activeReview.state === 'open') {
      statusItems.push({
        key: 'close',
        disabled: stateBusy,
        destructive: true,
        onClick: runStateAction(reviewActions.handleCloseReview),
        icon: <GitPullRequestClosed className="size-3.5" />,
        label: t(
          'auto.components.right.sidebar.HostedReviewActions.closeReview',
          'Close {{review}}',
          {
            review: shortLabel
          }
        )
      })
    } else if (activeReview.state === 'closed') {
      statusItems.push({
        key: 'reopen',
        disabled: stateBusy,
        onClick: runStateAction(reviewActions.handleReopenReview),
        icon: <CircleDot className="size-3.5 text-status-success" />,
        label: t(
          'auto.components.right.sidebar.HostedReviewActions.3ce211ece6',
          'Reopen {{value0}}',
          {
            value0: shortLabel
          }
        )
      })
    } else if (activeWorktree) {
      statusItems.push({
        key: 'delete',
        disabled: isDeletingWorktree,
        destructive: true,
        onClick: () => {
          setStatusOpen(false)
          runWorktreeDelete(
            activeWorktree.id,
            activeWorktree.hostId ? { expectedHostId: activeWorktree.hostId } : {}
          )
        },
        icon: isDeletingWorktree ? (
          <LoaderCircle className="size-3.5 animate-spin" />
        ) : (
          <Trash2 className="size-3.5" />
        ),
        label: activeWorktree.isMainWorktree
          ? t('auto.components.sidebar.RemoveFolderDialog.b79b39d865', 'Remove Project')
          : t('auto.components.right.sidebar.HostedReviewActions.e4aca40024', 'Delete Workspace')
      })
    }
  }

  return {
    statusOpen,
    setStatusOpen,
    canActOnState,
    secondaryStatus,
    statusItems,
    actionError: reviewActions.actionError,
    showBranchRow,
    stack
  }
}

export function PullRequestTabStatusPopoverContent({
  model,
  activeReview,
  secondaryStatus,
  statusItems,
  includeBranch = false,
  showBranchRow = false
}: {
  model: ChecksPanelActiveContentModel
  activeReview: HostedReviewInfo
  secondaryStatus: string | null
  statusItems: PullRequestTabStatusItem[]
  includeBranch?: boolean
  showBranchRow?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const hasTopItems = activeReview.state === 'merged' || statusItems.length > 0
  return (
    <>
      {hasTopItems ? (
        <div className={includeBranch ? 'p-1' : undefined}>
          {activeReview.state === 'merged' ? (
            <div className="flex items-center gap-2 px-2 py-1.5 text-xs text-muted-foreground">
              <ReviewStateIcon state="merged" provider={activeReview.provider} />
              <span>{secondaryStatus ?? t('pullRequestTab.state.merged', 'Merged')}</span>
            </div>
          ) : null}
          {statusItems.map((item) => (
            <button
              key={item.key}
              type="button"
              disabled={item.disabled}
              onClick={item.onClick}
              className={cn(MENU_ITEM, item.destructive ? 'text-destructive' : 'text-foreground')}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      ) : null}
      {includeBranch && showBranchRow ? (
        <div className={hasTopItems ? 'border-t border-border' : undefined}>
          <PullRequestTabBranchPopover model={model} />
        </div>
      ) : null}
    </>
  )
}
