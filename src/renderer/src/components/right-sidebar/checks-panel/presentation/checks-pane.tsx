import { useId, useState } from 'react'
import { CircleCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import {
  localizedHostedReviewCopy,
  resolveSupportedHostedReviewCopyProvider
} from '@/i18n/hosted-review-localized-copy'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import type { PRCheckDetail } from '#shared/github/checks/check-types'
import type { HostedReviewInfo } from '#shared/source-control/hosted-review/hosted-review-contracts'
import { type ChecksListProps, useChecksListState } from '../refresh/use-checks-list-state'
import { isDetailedChecksPanelReviewProvider } from '../review-state/checks-panel-review'
import { CHECK_COLOR } from './check-presentation'
import { splitPassedChecks } from './check-order'
import { ChecksPaneDetails, PaneSkeletonBar } from './checks-pane-details'
import { ChecksPaneRow, PANE_ROW, PANE_ROW_BUTTON, PaneRowChevron } from './checks-pane-row'
import { SummaryOnlyHostedReviewChecks } from './summary-only-review-section'

type ChecksPaneProps = Omit<ChecksListProps, 'detailsStickySurface' | 'openFirstFailure'> & {
  review: HostedReviewInfo
  /** False until a read settles: an unread list must not claim there are no checks. */
  checksRead: boolean
  /** Settles when the request does and reports its own failure. Left out where reruns aren't offered. */
  onRerun?: (check: PRCheckDetail) => Promise<void>
  onRetry: () => void
}

// Holding Enter or Space must not toggle a row, or open a link, again and again.
function ignoreHeldKey(event: React.KeyboardEvent): void {
  if (
    event.repeat &&
    (event.key === 'Enter' || event.key === ' ') &&
    event.target instanceof HTMLButtonElement
  ) {
    event.preventDefault()
  }
}

function ChecksPaneLoading(): React.JSX.Element {
  const t = useTranslate()
  return (
    <div role="status" aria-label={t('pullRequestSidebar.loadingChecks', 'Loading checks')}>
      <div
        aria-hidden="true"
        className="animate-in fade-in-0 fill-mode-backwards delay-150 motion-reduce:animate-none"
      >
        {['w-3/5', 'w-1/2', 'w-2/3', 'w-2/5'].map((width) => (
          <div key={width} className={PANE_ROW}>
            <PaneSkeletonBar className="size-4 shrink-0 rounded-full @max-[240px]:size-3.5" />
            <PaneSkeletonBar className={width} />
          </div>
        ))}
      </div>
    </div>
  )
}

function DetailedChecks({
  review,
  checksRead,
  onRerun,
  onRetry,
  ...list
}: ChecksPaneProps): React.JSX.Element {
  const t = useTranslate()
  const passedId = useId()
  const { checks, pipelineCheck, checksError, checkDetailsContextKey } = list
  const state = useChecksListState({ ...list, openFirstFailure: false })
  const { resolvedWorktreeId, detailsByCheckKey } = state
  // Kept with its review, so another one starts folded.
  const [passedOpenFor, setPassedOpenFor] = useState<string | null>(null)
  const passedOpen = passedOpenFor === checkDetailsContextKey
  const longestName = Math.max(
    pipelineCheck?.name.length ?? 0,
    ...checks.map((check) => check.name.length)
  )
  const { attention, passed } = splitPassedChecks(state.rows)
  const { providerName } = localizedHostedReviewCopy(
    resolveSupportedHostedReviewCopyProvider(review.provider),
    t
  )

  const viewFull = (row: (typeof state.rows)[number], worktreeId: string): void => {
    const loaded = detailsByCheckKey[row.key]
    appStoreActions.openCheckRunDetails(worktreeId, checkDetailsContextKey, row.check, {
      requestId: loaded?.requestId,
      details: loaded?.details ?? null,
      loading: loaded?.loading ?? false,
      error: loaded?.error ?? null,
      githubRepository: list.githubRepository ?? null,
      gitlabProjectRef: list.getGitLabProjectRef?.() ?? null
    })
  }
  const renderRow = (row: (typeof state.rows)[number]): React.JSX.Element => {
    const expanded = state.expandedCheckKeys.has(row.key)
    return (
      <div key={row.key}>
        <ChecksPaneRow
          check={row.check}
          providerName={providerName}
          longestName={longestName}
          expanded={expanded}
          onOpen={() => state.toggleCheckExpanded(row)}
          onRerun={onRerun}
        />
        <Collapse open={expanded}>
          <ChecksPaneDetails
            check={row.check}
            state={detailsByCheckKey[row.key]}
            providerName={providerName}
            onViewFull={resolvedWorktreeId ? () => viewFull(row, resolvedWorktreeId) : undefined}
            onRetry={() => state.retryCheckDetails(row)}
          />
        </Collapse>
      </div>
    )
  }

  if (checks.length === 0 && !pipelineCheck && !checksError && !checksRead) {
    return <ChecksPaneLoading />
  }
  const pipelineUrl = pipelineCheck?.url
  return (
    <>
      {pipelineCheck ? (
        <ChecksPaneRow
          check={pipelineCheck}
          providerName={providerName}
          longestName={longestName}
          onOpen={pipelineUrl ? (event) => openAppHttpLink(pipelineUrl, { event }) : undefined}
        />
      ) : null}
      {checks.length === 0 && checksError ? (
        <div
          role="alert"
          className="flex flex-wrap gap-x-2 px-3 py-2 text-[13px] leading-5 text-muted-foreground"
        >
          <span>{t('pullRequestSidebar.couldNotLoadChecks', "Couldn't load checks")}</span>
          <Button type="button" variant="link-quiet" size="inlineInherit" onClick={onRetry}>
            {t('common.retry', 'Retry')}
          </Button>
          <p className="w-full text-xs wrap-anywhere">{checksError}</p>
        </div>
      ) : checks.length === 0 && !pipelineCheck ? (
        <p className={cn(PANE_ROW, 'text-muted-foreground')}>
          {t('pullRequestSidebar.noChecksYet', 'No checks yet')}
        </p>
      ) : null}
      {attention.map(renderRow)}
      {passed.length > 0 ? (
        <>
          <div className={cn(PANE_ROW, 'hover:bg-accent/60')}>
            <button
              type="button"
              className={PANE_ROW_BUTTON}
              aria-expanded={passedOpen}
              aria-controls={passedOpen ? passedId : undefined}
              onClick={() => setPassedOpenFor(passedOpen ? null : checkDetailsContextKey)}
            >
              <CircleCheck
                aria-hidden="true"
                className={cn('size-4 shrink-0 @max-[240px]:size-3.5', CHECK_COLOR.success)}
              />
              <span className="min-w-0 flex-1 truncate text-muted-foreground">
                {t('pullRequestSidebar.checksPassed', '{{count}} passed', { count: passed.length })}
              </span>
            </button>
            <PaneRowChevron open={passedOpen} />
          </div>
          <Collapse id={passedId} open={passedOpen}>
            {passed.map(renderRow)}
          </Collapse>
        </>
      ) : null}
      {checks.length >= 100 ? (
        <p className="px-3 py-2 text-xs text-muted-foreground">
          {t(
            'auto.components.right.sidebar.checks.panel.content.cbcc4ab3db',
            'Showing first 100 checks'
          )}
        </p>
      ) : null}
    </>
  )
}

/** The Pull request page's Checks tab. Rows run edge to edge and own the 12px page edge. */
export function ChecksPane(props: ChecksPaneProps): React.JSX.Element {
  const { review } = props
  const t = useTranslate()
  return (
    <section
      aria-label={t('auto.components.PullRequestPage.94d95cf1f7', 'Checks')}
      className="@container pt-1 pb-3 text-foreground"
      onKeyDownCapture={ignoreHeldKey}
    >
      {isDetailedChecksPanelReviewProvider(review.provider) ? (
        <DetailedChecks {...props} />
      ) : (
        <SummaryOnlyHostedReviewChecks review={review} />
      )}
    </section>
  )
}
