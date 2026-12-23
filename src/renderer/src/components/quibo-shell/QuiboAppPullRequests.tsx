import type React from 'react'
import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { GitHubWorkItem } from '../../../../shared/github/work-items/work-item-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { TaskSourceContext } from '../../../../shared/work-items/task-source-context'
import { pullRequestElement, QuiboAppPullRequestRow } from './QuiboAppPullRequestRow'
import { ticketForPullRequest } from './quibo-pull-request-ticket'
import type { QuiboSourcedTicket } from './quibo-work-items'
import {
  PULL_REQUEST_LIMIT,
  useQuiboAppPullRequests,
  type QuiboPullRequestFilter,
  type QuiboPullRequestProblem
} from './use-quibo-app-pull-requests'
import type { QuiboTicketDrawer } from './use-quibo-ticket-drawer'

const FILTERS: readonly QuiboPullRequestFilter[] = ['all', 'open', 'review', 'merged']

function filterLabel(filter: QuiboPullRequestFilter, t: Translate): string {
  switch (filter) {
    case 'all':
      return t('quibo.shell.apps.pr.filterAll', 'All')
    case 'open':
      return t('quibo.shell.apps.pr.filterOpen', 'Open')
    case 'review':
      return t('quibo.shell.apps.pr.filterReview', 'Review')
    case 'merged':
      return t('quibo.shell.apps.pr.filterMerged', 'Merged')
  }
}

function emptyLabel(filter: QuiboPullRequestFilter, limited: boolean, t: Translate): string {
  switch (filter) {
    case 'all':
      return t('quibo.shell.apps.pr.emptyAll', 'This repository has no pull requests.')
    case 'open':
      return t('quibo.shell.apps.pr.emptyOpen', 'No open pull requests.')
    case 'review':
      return limited
        ? t(
            'quibo.shell.apps.pr.emptyReviewLimited',
            'None of the newest {{count}} open pull requests waits for a review from a person.',
            { count: PULL_REQUEST_LIMIT }
          )
        : t(
            'quibo.shell.apps.pr.emptyReview',
            'No open pull request waits for a review from a person.'
          )
    case 'merged':
      return t('quibo.shell.apps.pr.emptyMerged', 'No merged pull requests.')
  }
}

function problemLabel(problem: QuiboPullRequestProblem, computer: string, t: Translate): string {
  switch (problem) {
    case 'gh-missing':
      return t(
        'quibo.shell.apps.pr.ghMissing',
        'The GitHub command line tool (gh) is not installed on {{computer}}, so its pull requests cannot be read.',
        { computer }
      )
    case 'signed-out':
      return t(
        'quibo.shell.apps.pr.signedOut',
        'GitHub is signed out on {{computer}}. Run gh auth login there, then try again.',
        { computer }
      )
    case 'not-github':
      return t(
        'quibo.shell.apps.pr.notGitHub',
        'No GitHub remote was found for this repository, so it has no pull requests to show.'
      )
    case 'needs-update':
      return t(
        'quibo.shell.apps.pr.needsUpdate',
        '{{computer}} cannot list the pull requests of a fork yet. Update Quibo there.',
        { computer }
      )
    case 'unread':
      return t(
        'quibo.shell.apps.pr.unread',
        'Could not read the pull requests through {{computer}}. GitHub may be out of reach or limiting requests.',
        { computer }
      )
  }
}

type QuiboAppPullRequestsProps = {
  repo: Repo
  /** The computer that holds the repository. */
  computer: string
  sourceContext: TaskSourceContext | null
  tickets: readonly QuiboSourcedTicket[]
  drawer: QuiboTicketDrawer
  onReview: (item: GitHubWorkItem) => void
}

export function QuiboAppPullRequests({
  repo,
  computer,
  tickets,
  drawer,
  onReview,
  ...source
}: QuiboAppPullRequestsProps): React.JSX.Element {
  const t = useTranslate()
  const [filter, setFilter] = useState<QuiboPullRequestFilter>('open')
  const [openNumber, setOpenNumber] = useState<number | null>(null)
  const { items, loading, problem, reviewUnknown, limited, refresh } = useQuiboAppPullRequests(
    repo,
    filter
  )
  const shown = problem === 'not-github' ? [] : (items ?? [])
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <ToggleGroup
          type="single"
          size="xs"
          variant="outline"
          value={filter}
          onValueChange={(value) => {
            const next = FILTERS.find((id) => id === value)
            if (next) {
              setFilter(next)
            }
          }}
          aria-label={t('quibo.shell.apps.pr.filters', 'Which pull requests to show')}
        >
          {FILTERS.map((id) => (
            <ToggleGroupItem key={id} value={id}>
              {filterLabel(id, t)}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <Button
          size="icon-xs"
          variant="ghost"
          disabled={loading}
          aria-label={t('quibo.shell.apps.pr.refresh', 'Refresh pull requests')}
          onClick={refresh}
        >
          <RefreshCw className={cn(loading && 'animate-spin')} />
        </Button>
        {filter === 'review' ? (
          <p className="text-xs text-muted-foreground">
            {t(
              'quibo.shell.apps.pr.reviewMeaning',
              'Open pull requests that ask a person on GitHub for a review. Requests to a team only are not listed.'
            )}
          </p>
        ) : null}
      </div>
      {problem ? (
        <div
          role="status"
          className="flex flex-wrap items-center gap-3 rounded-md border border-border bg-card px-3 py-2.5 text-xs"
        >
          <span className="min-w-0 flex-1">{problemLabel(problem, computer, t)}</span>
          {problem === 'not-github' ? null : (
            <Button size="xs" variant="outline" onClick={refresh}>
              {t('common.retry', 'Retry')}
            </Button>
          )}
        </div>
      ) : null}
      {problem && shown.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          {t('quibo.shell.apps.pr.stale', 'This is the last list that was read.')}
        </p>
      ) : null}
      {reviewUnknown ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'quibo.shell.apps.pr.reviewUnknown',
            '{{computer}} does not say who was asked for a review, so some may be missing.',
            { computer }
          )}
        </p>
      ) : null}
      {shown.length > 0 ? (
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
          {shown.map((item) => (
            <li key={item.number}>
              <QuiboAppPullRequestRow
                {...source}
                item={item}
                repo={repo}
                ticket={ticketForPullRequest(item, tickets)}
                open={openNumber === item.number}
                onOpenChange={(open) => setOpenNumber(open ? item.number : null)}
                onOpenTicket={({ key, id }) =>
                  drawer.open({ kind: 'engine', key, id }, () => pullRequestElement(item.number))
                }
                onReview={() => onReview(item)}
              />
            </li>
          ))}
        </ul>
      ) : problem ? null : loading ? (
        <DelayedLoadingStatus label={t('quibo.shell.apps.pr.loading', 'Loading pull requests…')} />
      ) : (
        <p className="text-sm text-muted-foreground">{emptyLabel(filter, limited, t)}</p>
      )}
      {limited && shown.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'quibo.shell.apps.pr.limited',
            'Only the newest {{count}} pull requests were read. Older ones are on GitHub.',
            { count: PULL_REQUEST_LIMIT }
          )}
        </p>
      ) : null}
    </div>
  )
}
