import React, { useState } from 'react'
import {
  Check,
  CircleCheck,
  CircleDashed,
  CircleDot,
  CircleX,
  GitPullRequestArrow,
  GitPullRequestClosed,
  LoaderCircle,
  Trash2
} from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { SpinnerFrame } from '@/components/ui/LoadingSpinner'
import { useAppStore } from '@/store/index'
import { useHostedReviewActions } from '@/components/right-sidebar/hosted-review/provider-actions/use-hosted-review-actions'
import { HostedReviewActionError } from '@/components/right-sidebar/hosted-review/provider-actions/HostedReviewStateActions'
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
import type {
  GitHubAssignableUser,
  GitHubPRFile
} from '../../../../shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItem } from '../../../../shared/github/work-items/work-item-types'
import type { TaskSourceContext } from '../../../../shared/work-items/task-source-context'
import { PRReviewersPanel } from '@/components/pull-request-page/reviewers/panel'
import { PullRequestTabBranchPopover } from './PullRequestTabBranchPopover'
import { PullRequestTabChecksPopover } from './PullRequestTabChecksPopover'
import { PullRequestTabFilesChanged } from './PullRequestTabDiffAndPickers'
import {
  getHostedReviewStateLabel,
  getReviewDecisionLabel,
  ReviewStateIcon
} from './review-state-icon'

export type PullRequestTabSideColumnGitHubDetail = {
  workItem: GitHubWorkItem
  repoPath: string | null
  sourceContext?: TaskSourceContext | null
  loading: boolean
  files: GitHubPRFile[]
  onMutated: () => void
  onReviewersRequested: (reviewRequests: GitHubAssignableUser[]) => void
  onOpenFileDiff: (filePath: string) => void
  onOpenAllDiff: () => void
}

const MENU_ITEM =
  'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent disabled:opacity-50'
const ROW_BTN =
  'flex min-h-8 w-full items-center gap-2 rounded-md px-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent'

export function PullRequestTabSideColumn({
  model,
  coldChecks,
  githubDetail
}: {
  model: ChecksPanelActiveContentModel
  coldChecks: boolean
  githubDetail?: PullRequestTabSideColumnGitHubDetail | null
}): React.JSX.Element | null {
  return model.activeReview && model.repo ? (
    <PullRequestTabSideColumnContent
      model={model}
      activeReview={model.activeReview}
      repo={model.repo}
      coldChecks={coldChecks}
      githubDetail={githubDetail}
    />
  ) : null
}

function PullRequestTabSideColumnContent({
  model,
  activeReview,
  repo,
  coldChecks,
  githubDetail
}: {
  model: ChecksPanelActiveContentModel
  activeReview: HostedReviewInfo
  repo: Repo
  coldChecks: boolean
  githubDetail?: PullRequestTabSideColumnGitHubDetail | null
}): React.JSX.Element {
  const t = useTranslate()
  const [statusOpen, setStatusOpen] = useState(false)
  const { activeConflictReview, activeWorktree, checks, gitLabPipelineCheck, pr } = model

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

  const handleDeleteWorktree = () => {
    if (!activeWorktree) {
      return
    }
    setStatusOpen(false)
    runWorktreeDelete(
      activeWorktree.id,
      activeWorktree.hostId ? { expectedHostId: activeWorktree.hostId } : {}
    )
  }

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
  const checksOutcome = pipelineFailed
    ? 'failure'
    : checksSummary
      ? getProviderChecksOutcome(checksSummary)
      : activeReview.status === 'failure' ||
          activeReview.status === 'pending' ||
          activeReview.status === 'success'
        ? activeReview.status
        : 'neutral'

  const stack = activeReview.provider === 'github' ? pr?.stack : undefined
  const commitsBehind = activeReview.conflictSummary?.commitsBehind ?? 0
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

  const branchSummary = activeConflictReview
    ? t('pullRequestTab.branch.conflicts', 'Conflicts')
    : activeReview.state !== 'merged' && commitsBehind > 0
      ? t('pullRequestTab.branch.behind', '{{count}} behind', { count: commitsBehind })
      : stack
        ? t('pullRequestTab.branch.stackPosition', 'Stack {{pos}} of {{total}}', {
            pos: stack.position,
            total: stack.size
          })
        : t('pullRequestTab.branch.clean', 'Up to date')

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
  const statusItems: {
    key: string
    label: string
    icon: React.ReactNode
    disabled: boolean
    destructive?: boolean
    onClick: () => void
  }[] = []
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
        { review: shortLabel }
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
        { value0: shortLabel }
      )
    })
  } else if (activeWorktree) {
    statusItems.push({
      key: 'delete',
      disabled: isDeletingWorktree,
      destructive: true,
      onClick: handleDeleteWorktree,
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

  return (
    <aside className="sticky top-0 w-[250px] shrink-0 space-y-5 pt-1.5">
      <div>
        <div className="mb-1.5 pl-0.5 text-xs text-muted-foreground">
          {t('pullRequestTab.side.status', 'Status')}
        </div>
        <div className="flex min-h-8 flex-wrap items-center gap-1.5">
          <Popover open={statusOpen} onOpenChange={setStatusOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                disabled={!canActOnState}
                data-testid="pr-tab-status-trigger"
                className="-ml-1.5 inline-flex h-7 items-center gap-1.5 rounded-md px-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:cursor-default disabled:hover:bg-transparent"
              >
                <ReviewStateIcon state={activeReview.state} provider={activeReview.provider} />
                <span>{getHostedReviewStateLabel(activeReview.state, t)}</span>
              </button>
            </PopoverTrigger>
            <PopoverContent tone="menu" align="end" sideOffset={6} className="w-56">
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
                  className={cn(
                    MENU_ITEM,
                    item.destructive ? 'text-destructive' : 'text-foreground'
                  )}
                >
                  {item.icon}
                  <span>{item.label}</span>
                </button>
              ))}
            </PopoverContent>
          </Popover>
          {secondaryStatus ? (
            <span
              className={cn(
                'text-xs',
                activeConflictReview ? 'text-destructive' : 'text-muted-foreground'
              )}
            >
              {secondaryStatus}
            </span>
          ) : null}
        </div>
        <HostedReviewActionError message={reviewActions.actionError} />
      </div>

      {githubDetail ? (
        <PRReviewersPanel
          item={githubDetail.workItem}
          loading={githubDetail.loading}
          repoPath={githubDetail.repoPath}
          sourceContext={githubDetail.sourceContext}
          onReviewersRequested={githubDetail.onReviewersRequested}
          onMutated={githubDetail.onMutated}
        />
      ) : null}

      <div>
        <div className="mb-1.5 pl-0.5 text-xs text-muted-foreground">
          {t('pullRequestTab.side.changes', 'Changes')}
        </div>
        <div className="space-y-0.5">
          <Popover>
            <PopoverTrigger asChild>
              <button type="button" data-testid="pr-tab-checks-trigger" className={ROW_BTN}>
                {checksOutcome === 'failure' ? (
                  <CircleX className="size-3.5 shrink-0 text-destructive" />
                ) : checksOutcome === 'pending' ? (
                  <SpinnerFrame>
                    <LoaderCircle className="block size-3.5 text-status-warning" />
                  </SpinnerFrame>
                ) : checksOutcome === 'success' ? (
                  <CircleCheck className="size-3.5 shrink-0 text-status-success" />
                ) : (
                  <CircleDashed className="size-3.5 shrink-0 text-muted-foreground" />
                )}
                <span>{t('auto.components.PullRequestPage.94d95cf1f7', 'Checks')}</span>
                <span className="flex-1" />
                {failingCount + pendingCount + passedCount > 0 ? (
                  <span className="flex h-1 w-[72px] gap-0.5" aria-hidden>
                    {(
                      [
                        [failingCount, 'bg-destructive'],
                        [pendingCount, 'bg-status-warning'],
                        [passedCount, 'bg-status-success']
                      ] as const
                    ).map(([count, bg]) =>
                      count > 0 ? (
                        <i key={bg} className={cn('rounded-full', bg)} style={{ flex: count }} />
                      ) : null
                    )}
                  </span>
                ) : coldChecks ? (
                  <LoaderCircle className="size-3 animate-spin text-muted-foreground" />
                ) : (
                  <span className="text-[11px] text-muted-foreground">
                    {checksSummary && checksSummary.total > 0
                      ? checksSummary.total
                      : t('pullRequestTab.checks.none', 'None')}
                  </span>
                )}
              </button>
            </PopoverTrigger>
            <PopoverContent
              tone="panel"
              align="end"
              sideOffset={6}
              className="w-[min(560px,calc(100vw-32px))]"
            >
              <PullRequestTabChecksPopover model={model} coldChecks={coldChecks} />
            </PopoverContent>
          </Popover>

          {showBranchRow ? (
            <Popover>
              <PopoverTrigger asChild>
                <button type="button" data-testid="pr-tab-branch-trigger" className={ROW_BTN}>
                  {activeConflictReview ? (
                    <CircleX className="size-3.5 shrink-0 text-destructive" />
                  ) : (
                    <Check className="size-3.5 shrink-0 text-muted-foreground" />
                  )}
                  <span>{t('pullRequestTab.side.branch', 'Branch')}</span>
                  <span className="flex-1" />
                  <span
                    className={cn(
                      'truncate text-xs',
                      activeConflictReview ? 'text-destructive' : 'text-muted-foreground'
                    )}
                  >
                    {branchSummary}
                  </span>
                </button>
              </PopoverTrigger>
              <PopoverContent tone="panel" align="end" sideOffset={6} className="w-[340px]">
                <PullRequestTabBranchPopover model={model} />
              </PopoverContent>
            </Popover>
          ) : null}
        </div>
      </div>

      {githubDetail && githubDetail.files.length > 0 ? (
        <PullRequestTabFilesChanged
          files={githubDetail.files}
          onOpenFileDiff={githubDetail.onOpenFileDiff}
          onOpenAllDiff={githubDetail.onOpenAllDiff}
        />
      ) : null}
    </aside>
  )
}
