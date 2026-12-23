import type React from 'react'
import { ChevronDown, FileDiff, Ticket } from 'lucide-react'
import { useGitHubWorkItemDetails } from '@/components/github-item-dialog/load-item-details/use-github-work-item-details'
import { WorkItemDetailsErrorPane } from '@/components/github-item-dialog/load-item-details/work-item-details-error-pane'
import { getChecksSummaryLabel } from '@/components/github/pr-check-counts'
import { WorkItemStateBadge } from '@/components/github/work-item-state-badge'
import { formatRelativeTime } from '@/components/github/work-item-state-presentation'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { PRReviewDecision } from '../../../../shared/github/pull-requests/pull-request-types'
import type {
  GitHubWorkItem,
  GitHubWorkItemDetails
} from '../../../../shared/github/work-items/work-item-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { TaskSourceContext } from '../../../../shared/work-items/task-source-context'
import type { QuiboSourcedTicket } from './quibo-work-items'

export const pullRequestElement = (number: number): HTMLElement | null =>
  document.querySelector(`[data-quibo-pull-request="${number}"]`)

type QuiboAppPullRequestRowProps = {
  item: GitHubWorkItem
  repo: Repo
  sourceContext: TaskSourceContext | null
  ticket: QuiboSourcedTicket | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onOpenTicket: (ticket: QuiboSourcedTicket) => void
  onReview: () => void
}

function reviewLabel(decision: PRReviewDecision | null | undefined, t: Translate): string | null {
  switch (decision) {
    case 'APPROVED':
      return t('quibo.shell.factory.reviewApproved', 'Approved')
    case 'CHANGES_REQUESTED':
      return t('quibo.shell.apps.pr.changesRequested', 'Changes requested')
    case 'REVIEW_REQUIRED':
      return t('quibo.shell.apps.pr.reviewRequired', 'Needs a review before merging')
    case null:
    case undefined:
      return null
  }
}

export function QuiboAppPullRequestRow({
  open,
  onOpenChange,
  ...props
}: QuiboAppPullRequestRowProps): React.JSX.Element {
  const t = useTranslate()
  const { item } = props
  const facts = [
    item.author,
    item.branchName,
    t('quibo.shell.apps.pr.updated', 'updated {{when}}', {
      when: formatRelativeTime(item.updatedAt)
    })
  ].filter(Boolean)
  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <CollapsibleTrigger asChild>
        <button
          type="button"
          data-quibo-pull-request={item.number}
          className="group flex w-full items-center gap-3 px-3.5 py-2.5 text-left text-sm outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-baseline gap-2">
              <span className="shrink-0 font-mono text-xs text-muted-foreground">
                #{item.number}
              </span>
              <span className="truncate font-medium">{item.title}</span>
            </span>
            <span className="mt-0.5 block truncate text-xs text-muted-foreground">
              {facts.join(' · ')}
            </span>
          </span>
          <WorkItemStateBadge item={item} closedIssue="neutral" className="shrink-0" />
          <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <PullRequestDetails {...props} />
      </CollapsibleContent>
    </Collapsible>
  )
}

function PullRequestDetails({
  item,
  repo,
  sourceContext,
  ticket,
  onOpenTicket,
  onReview
}: Omit<QuiboAppPullRequestRowProps, 'open' | 'onOpenChange'>): React.JSX.Element {
  const t = useTranslate()
  const { details, error, retryStartingWsl } = useGitHubWorkItemDetails({
    workItem: item,
    repoPath: repo.path,
    effectiveRepoId: repo.id,
    sourceContext,
    initialTab: 'files'
  })
  return (
    <div className="space-y-3 px-3.5 pt-1 pb-3.5 text-xs">
      {details ? (
        <PullRequestFacts details={details} />
      ) : error ? (
        <WorkItemDetailsErrorPane error={error} onRetryStartingWsl={retryStartingWsl} />
      ) : (
        <DelayedLoadingStatus label={t('quibo.shell.apps.pr.loadingDetails', 'Loading details…')} />
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="xs" variant="outline" data-quibo-review-diff="" onClick={onReview}>
          <FileDiff />
          {t('quibo.shell.apps.pr.reviewDiff', 'Review diff')}
        </Button>
        {ticket ? (
          <Button
            size="xs"
            variant="ghost"
            data-quibo-open-ticket=""
            className="max-w-full min-w-0"
            onClick={() => onOpenTicket(ticket)}
          >
            <Ticket />
            <span className="truncate">
              {t('quibo.shell.apps.pr.openTicket', 'Ticket {{id}}: {{title}}', {
                id: ticket.cardId,
                title: ticket.title
              })}
            </span>
          </Button>
        ) : (
          <span className="text-muted-foreground">
            {t('quibo.shell.apps.pr.noTicket', 'No ticket found for this pull request')}
          </span>
        )}
      </div>
    </div>
  )
}

function PullRequestFacts({
  details: { item, checks, files, filesUnavailable }
}: {
  details: GitHubWorkItemDetails
}): React.JSX.Element {
  const t = useTranslate()
  const facts = [
    item.baseRefName
      ? t('quibo.shell.apps.pr.into', 'into {{branch}}', { branch: item.baseRefName })
      : null,
    checks ? getChecksSummaryLabel(checks, item, t) : null,
    reviewLabel(item.reviewDecision, t)
  ].filter(Boolean)
  return (
    <>
      <p className="text-muted-foreground">{facts.join(' · ')}</p>
      {filesUnavailable || !files ? (
        <p className="text-muted-foreground">
          {t('quibo.shell.apps.pr.filesUnread', 'Could not read the changed files.')}
        </p>
      ) : files.length === 0 ? (
        <p className="text-muted-foreground">
          {t('quibo.shell.apps.pr.noFiles', 'This pull request changes no files.')}
        </p>
      ) : (
        <ul className="max-h-48 divide-y divide-border overflow-y-auto rounded-md border border-border scrollbar-sleek">
          {files.map((file) => (
            <li key={file.path} className="flex items-center gap-3 px-2.5 py-1.5">
              <span className="min-w-0 flex-1 truncate font-mono" title={file.path}>
                {file.path}
              </span>
              <span className="shrink-0 font-mono text-status-success">+{file.additions}</span>
              <span className="shrink-0 font-mono text-destructive">−{file.deletions}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
