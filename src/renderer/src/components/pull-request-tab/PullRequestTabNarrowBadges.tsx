import React, { useRef, useState } from 'react'
import { CircleCheck, CircleDashed, CircleX, LoaderCircle } from 'lucide-react'
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { GitHubUserAvatar } from '@/components/github/github-user-avatar'
import { PRReviewersPanel } from '@/components/pull-request-page/reviewers/panel'
import { HostedReviewActionError } from '@/components/right-sidebar/hosted-review/provider-actions/HostedReviewStateActions'
import type { ChecksPanelActiveContentModel } from '@/components/right-sidebar/checks-panel/presentation/active-content-props'
import type { HostedReviewInfo } from '../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { Repo } from '../../../../shared/repository/repo-types'
import { getGitHubPRReviewerRows } from '../../../../shared/github/pull-requests/pr-reviewer-display'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { PullRequestTabChecksPopover } from './PullRequestTabChecksPopover'
import type { PullRequestTabSideColumnGitHubDetail } from './PullRequestTabSideColumn'
import {
  ChecksOutcomeIcon,
  getPullRequestTabChecksSummary,
  PullRequestTabStatusPopoverContent,
  usePullRequestTabStatusMenu
} from './PullRequestTabStatusPopover'
import {
  getHostedReviewStateLabel,
  getReviewDecisionLabel,
  ReviewStateIcon
} from './review-state-icon'

const BADGE_BTN =
  'inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-secondary px-2.5 pl-2 text-xs text-foreground transition-colors hover:bg-accent disabled:cursor-default disabled:hover:bg-secondary'

export function PullRequestTabNarrowBadges({
  model,
  coldChecks,
  githubDetail
}: {
  model: ChecksPanelActiveContentModel
  coldChecks: boolean
  githubDetail?: PullRequestTabSideColumnGitHubDetail | null
}): React.JSX.Element | null {
  return model.activeReview && model.repo ? (
    <PullRequestTabNarrowBadgesContent
      model={model}
      activeReview={model.activeReview}
      repo={model.repo}
      coldChecks={coldChecks}
      githubDetail={githubDetail}
    />
  ) : null
}

function PullRequestTabNarrowBadgesContent({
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
  const [reviewersOpen, setReviewersOpen] = useState(false)
  const badgesRowRef = useRef<HTMLDivElement>(null)
  const { activeConflictReview } = model
  const statusMenu = usePullRequestTabStatusMenu(model, activeReview, repo)
  const { checksSummary, failingCount, pendingCount, checksOutcome } =
    getPullRequestTabChecksSummary(model, activeReview)

  const reviewers = githubDetail ? getGitHubPRReviewerRows(githubDetail.workItem) : []
  const reviewDecision = githubDetail?.workItem.reviewDecision ?? activeReview.reviewDecision
  const reviewerDecisionLabel =
    getReviewDecisionLabel(reviewDecision, t) ??
    (reviewers.length > 0
      ? t('pullRequestTab.reviewers.awaitingReview', 'Awaiting review')
      : t('pullRequestTab.reviewers.addReviewer', 'Add reviewer'))

  const checksLabel =
    checksOutcome === 'failure'
      ? failingCount > 0
        ? t('pullRequestTab.checks.failingCount', '{{count}} failing', { count: failingCount })
        : t('pullRequestTab.checks.failed', 'Failed')
      : checksOutcome === 'pending'
        ? pendingCount > 0
          ? t('pullRequestTab.checks.runningCount', '{{count}} running', { count: pendingCount })
          : t('pullRequestTab.checks.running', 'Running')
        : checksOutcome === 'cancelled'
          ? t('pullRequestTab.checks.cancelled', 'Cancelled')
          : checksOutcome === 'success'
            ? t('pullRequestTab.checks.passed', 'Passed')
            : coldChecks
              ? t('pullRequestTab.checks.loading', 'Loading')
              : checksSummary && checksSummary.total > 0
                ? String(checksSummary.total)
                : t('pullRequestTab.checks.none', 'None')

  const statusDisabled = !statusMenu.canActOnState && !statusMenu.showBranchRow

  return (
    <div className="mb-5 @[860px]:hidden">
      <div ref={badgesRowRef} className="flex flex-wrap gap-x-5 gap-y-2.5">
        <div className="flex flex-col gap-1.5">
          <div className="pl-0.5 text-[11px] text-muted-foreground">
            {t('pullRequestTab.side.status', 'Status')}
          </div>
          <Popover open={statusMenu.statusOpen} onOpenChange={statusMenu.setStatusOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                disabled={statusDisabled}
                data-testid="pr-tab-narrow-status-trigger"
                className={BADGE_BTN}
              >
                <ReviewStateIcon state={activeReview.state} provider={activeReview.provider} />
                <span>{getHostedReviewStateLabel(activeReview.state, t)}</span>
                {activeConflictReview ? (
                  <span className="text-destructive">
                    · {t('pullRequestTab.status.conflicts', 'Conflicts')}
                  </span>
                ) : null}
              </button>
            </PopoverTrigger>
            <PopoverContent
              tone="panel"
              align="start"
              sideOffset={6}
              className="w-[min(360px,calc(100vw-32px))] p-0"
            >
              <PullRequestTabStatusPopoverContent
                model={model}
                activeReview={activeReview}
                secondaryStatus={statusMenu.secondaryStatus}
                statusItems={statusMenu.statusItems}
                includeBranch
                showBranchRow={statusMenu.showBranchRow}
              />
            </PopoverContent>
          </Popover>
        </div>

        {githubDetail ? (
          <div className="flex flex-col gap-1.5">
            <div className="pl-0.5 text-[11px] text-muted-foreground">
              {t('auto.components.PullRequestPage.00d3be6bcd', 'Reviewers')}
            </div>
            <Popover open={reviewersOpen} onOpenChange={setReviewersOpen}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  data-testid="pr-tab-narrow-reviewers-trigger"
                  className={BADGE_BTN}
                >
                  {reviewDecision === 'CHANGES_REQUESTED' ? (
                    <CircleX className="size-3.5 shrink-0 text-destructive" />
                  ) : reviewDecision === 'APPROVED' ? (
                    <CircleCheck className="size-3.5 shrink-0 text-status-success" />
                  ) : (
                    <CircleDashed className="size-3.5 shrink-0 text-muted-foreground" />
                  )}
                  <span>{reviewerDecisionLabel}</span>
                  {reviewers.length > 0 ? (
                    <span className="ml-0.5 inline-flex items-center">
                      {reviewers.slice(0, 3).map((reviewer, index) => (
                        <GitHubUserAvatar
                          key={reviewer.login}
                          login={reviewer.login}
                          avatarUrl={reviewer.avatarUrl}
                          className={cn('size-4 ring-1 ring-secondary', index > 0 && '-ml-1.5')}
                        />
                      ))}
                    </span>
                  ) : null}
                </button>
              </PopoverTrigger>
              <PopoverContent
                tone="panel"
                align="start"
                sideOffset={6}
                className="w-[min(340px,calc(100vw-32px))] p-0"
                onOpenAutoFocus={(event) => {
                  event.preventDefault()
                }}
              >
                <PRReviewersPanel
                  item={githubDetail.workItem}
                  loading={githubDetail.loading}
                  repoPath={githubDetail.repoPath}
                  sourceContext={githubDetail.sourceContext}
                  inline
                  onClose={() => setReviewersOpen(false)}
                  onReviewersRequested={githubDetail.onReviewersRequested}
                  onMutated={githubDetail.onMutated}
                />
              </PopoverContent>
            </Popover>
          </div>
        ) : null}

        <div className="flex flex-col gap-1.5">
          <div className="pl-0.5 text-[11px] text-muted-foreground">
            {t('auto.components.PullRequestPage.94d95cf1f7', 'Checks')}
          </div>
          <Popover>
            <PopoverAnchor virtualRef={badgesRowRef} />
            <PopoverTrigger asChild>
              <button
                type="button"
                data-testid="pr-tab-narrow-checks-trigger"
                className={BADGE_BTN}
              >
                {coldChecks && (checksOutcome === 'neutral' || checksOutcome === 'none') ? (
                  <LoaderCircle className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
                ) : (
                  <ChecksOutcomeIcon outcome={checksOutcome} />
                )}
                <span>{checksLabel}</span>
              </button>
            </PopoverTrigger>
            <PopoverContent
              tone="panel"
              align="start"
              sideOffset={6}
              className="w-[min(560px,calc(100vw-32px))]"
            >
              <PullRequestTabChecksPopover model={model} coldChecks={coldChecks} />
            </PopoverContent>
          </Popover>
        </div>
      </div>
      <HostedReviewActionError message={statusMenu.actionError} />
    </div>
  )
}
