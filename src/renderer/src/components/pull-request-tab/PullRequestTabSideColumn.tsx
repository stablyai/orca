import React from 'react'
import { Check, CircleX, LoaderCircle } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { HostedReviewActionError } from '@/components/right-sidebar/hosted-review/provider-actions/HostedReviewStateActions'
import type { ChecksPanelActiveContentModel } from '@/components/right-sidebar/checks-panel/presentation/active-content-props'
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
  ChecksOutcomeIcon,
  getPullRequestTabChecksSummary,
  PullRequestTabStatusPopoverContent,
  usePullRequestTabStatusMenu
} from './PullRequestTabStatusPopover'
import { getHostedReviewStateLabel, ReviewStateIcon } from './review-state-icon'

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
  const { activeConflictReview } = model
  const statusMenu = usePullRequestTabStatusMenu(model, activeReview, repo)
  const { checksSummary, failingCount, pendingCount, passedCount, checksOutcome } =
    getPullRequestTabChecksSummary(model, activeReview)

  const commitsBehind = activeReview.conflictSummary?.commitsBehind ?? 0
  const branchSummary = activeConflictReview
    ? t('pullRequestTab.branch.conflicts', 'Conflicts')
    : activeReview.state !== 'merged' && commitsBehind > 0
      ? t('pullRequestTab.branch.behind', '{{count}} behind', { count: commitsBehind })
      : statusMenu.stack
        ? t('pullRequestTab.branch.stackPosition', 'Stack {{pos}} of {{total}}', {
            pos: statusMenu.stack.position,
            total: statusMenu.stack.size
          })
        : t('pullRequestTab.branch.clean', 'Up to date')

  return (
    <aside className="sticky top-0 hidden w-[250px] shrink-0 space-y-5 pt-1.5 @[860px]:block">
      <div>
        <div className="mb-1.5 pl-0.5 text-xs text-muted-foreground">
          {t('pullRequestTab.side.status', 'Status')}
        </div>
        <div className="flex min-h-8 flex-wrap items-center gap-1.5">
          <Popover open={statusMenu.statusOpen} onOpenChange={statusMenu.setStatusOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                disabled={!statusMenu.canActOnState}
                data-testid="pr-tab-status-trigger"
                className="-ml-1.5 inline-flex h-7 items-center gap-1.5 rounded-md px-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:cursor-default disabled:hover:bg-transparent"
              >
                <ReviewStateIcon state={activeReview.state} provider={activeReview.provider} />
                <span>{getHostedReviewStateLabel(activeReview.state, t)}</span>
              </button>
            </PopoverTrigger>
            <PopoverContent tone="menu" align="end" sideOffset={6} className="w-56">
              <PullRequestTabStatusPopoverContent
                model={model}
                activeReview={activeReview}
                secondaryStatus={statusMenu.secondaryStatus}
                statusItems={statusMenu.statusItems}
              />
            </PopoverContent>
          </Popover>
          {statusMenu.secondaryStatus ? (
            <span
              className={cn(
                'text-xs',
                activeConflictReview ? 'text-destructive' : 'text-muted-foreground'
              )}
            >
              {statusMenu.secondaryStatus}
            </span>
          ) : null}
        </div>
        <HostedReviewActionError message={statusMenu.actionError} />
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
                <ChecksOutcomeIcon outcome={checksOutcome} />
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

          {statusMenu.showBranchRow ? (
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
