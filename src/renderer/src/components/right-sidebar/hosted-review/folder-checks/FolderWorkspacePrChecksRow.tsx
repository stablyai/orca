import { memo } from 'react'
import { ChevronRight, ExternalLink, GitMerge } from 'lucide-react'
import type { CheckDetailsReadOptions } from '../../checks-panel/refresh/use-checks-list-state'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { SpinnerFrame } from '@/components/ui/LoadingSpinner'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { useTranslate } from '@/i18n/use-translate'
import type { PRCheckDetail, PRCheckRunDetails } from '#shared/github/checks/check-types'
import {
  CHECK_COLOR,
  CHECK_ICON,
  prStateColor,
  PullRequestIcon
} from '../../checks-panel/presentation/check-presentation'
import { ChecksList } from '../../checks-panel/presentation/checks-list'
import { GiteaHostedReviewMergeBar } from '@/components/right-sidebar/hosted-review/provider-actions/GiteaHostedReviewMergeBar'
import { giteaMergeBarKey } from '@/runtime/repository-gitea/gitea-pr-merge-request'
import type { ParentPrChecksRow } from './parent-pr-checks-row-types'

type FolderWorkspacePrChecksRowProps = {
  row: ParentPrChecksRow
  expanded: boolean
  isReadingChecks: boolean
  onToggle: (rowId: string) => void
  onLoadCheckDetails: (
    row: ParentPrChecksRow,
    check: PRCheckDetail,
    options?: CheckDetailsReadOptions
  ) => Promise<PRCheckRunDetails | null>
  /** The row's own review changed or merged, so the panel rereads every attached repository. */
  onReviewMerged: () => void
  refreshGeneration: number
}

export const FolderWorkspacePrChecksRow = memo(function FolderWorkspacePrChecksRow({
  row,
  expanded,
  isReadingChecks,
  onToggle,
  onLoadCheckDetails,
  onReviewMerged,
  refreshGeneration
}: FolderWorkspacePrChecksRowProps): React.JSX.Element {
  const t = useTranslate()
  const ReviewIcon = row.provider === 'gitlab' ? GitMerge : PullRequestIcon
  const StatusIcon = CHECK_ICON[row.checkTone] ?? CHECK_ICON.neutral
  const showStatusIcon = row.checkTone !== 'neutral'
  const animateStatusIcon = row.checkTone === 'pending'
  const reviewProviderLabel = row.provider === 'gitlab' ? 'MR' : 'PR'
  const toggleDetailsLabel = expanded
    ? t(
        'auto.components.rightSidebar.FolderWorkspacePrChecksPanel.hideDetails',
        'Hide {{value0}} PR check details',
        { value0: row.worktree.displayName }
      )
    : t(
        'auto.components.rightSidebar.FolderWorkspacePrChecksPanel.showDetails',
        'Show {{value0}} PR check details',
        { value0: row.worktree.displayName }
      )
  const openExternalLabel = t(
    'auto.components.rightSidebar.FolderWorkspacePrChecksPanel.openReviewExternally',
    'Open {{value0}} externally',
    { value0: reviewProviderLabel }
  )
  return (
    <div
      className={cn(
        'group rounded-md border border-transparent',
        expanded ? 'border-border bg-card' : 'hover:bg-accent'
      )}
    >
      <div
        className={cn(
          'grid items-start gap-2',
          row.reviewUrl
            ? 'grid-cols-[auto_minmax(0,1fr)_auto_auto]'
            : 'grid-cols-[auto_minmax(0,1fr)_auto]'
        )}
      >
        <div
          role="button"
          tabIndex={0}
          className="col-span-full row-start-1 grid min-w-0 grid-cols-subgrid items-start rounded-md px-2 py-2 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          onClick={() => onToggle(row.id)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' && event.key !== ' ') {
              return
            }
            event.preventDefault()
            if (!event.repeat) {
              onToggle(row.id)
            }
          }}
          aria-expanded={expanded}
          aria-label={toggleDetailsLabel}
        >
          <ReviewIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0">
            <PrChecksRowHeader row={row} />
            <div className="mt-1 truncate text-[12px] text-foreground/90">{row.title}</div>
            <div className="mt-1 flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
              {showStatusIcon && animateStatusIcon ? (
                <SpinnerFrame>
                  <StatusIcon className={cn('block size-3', CHECK_COLOR[row.checkTone])} />
                </SpinnerFrame>
              ) : showStatusIcon ? (
                <StatusIcon className={cn('size-3 shrink-0', CHECK_COLOR[row.checkTone])} />
              ) : null}
              <span className="truncate">{row.summary}</span>
              {row.repo ? <span className="shrink-0">· {row.repo.displayName}</span> : null}
              {row.branch ? <span className="truncate">· {row.branch}</span> : null}
            </div>
            {row.detailNames.length > 0 ? (
              <div className="mt-1 truncate text-[11px] text-muted-foreground">
                {row.detailNames.join(', ')}
              </div>
            ) : null}
          </div>
          <ChevronRight
            className={cn(
              'col-start-[-2] mt-1 size-3 shrink-0 text-muted-foreground transition-transform',
              expanded && 'rotate-90'
            )}
          />
        </div>
        {row.reviewUrl ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                className="relative col-start-3 row-start-1 mt-2 rounded p-1 text-muted-foreground opacity-80 hover:bg-accent hover:text-foreground group-hover:opacity-100"
                aria-label={openExternalLabel}
                onClick={(event) => {
                  event.stopPropagation()
                  openAppHttpLink(row.reviewUrl!, { event })
                }}
                onKeyDown={(event) => event.stopPropagation()}
              >
                <ExternalLink className="size-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="left">{openExternalLabel}</TooltipContent>
          </Tooltip>
        ) : null}
      </div>
      {expanded ? (
        <div className="border-t border-border empty:hidden">
          {/* Why: the Gitea merge sits atop the opened row, before its checks, as on the desktop PR detail. */}
          {row.provider === 'gitea' && row.repo && row.reviewNumber !== null ? (
            <div className="px-2 py-2">
              <GiteaHostedReviewMergeBar
                key={giteaMergeBarKey(row.repo, row.reviewNumber)}
                review={{
                  number: row.reviewNumber,
                  state: row.reviewState ?? 'open',
                  status: row.reviewStatus ?? 'neutral',
                  mergeable: 'UNKNOWN',
                  headSha: row.reviewHeadSha,
                  url: row.reviewUrl
                }}
                repo={row.repo}
                refreshGeneration={refreshGeneration}
                onRefreshReview={onReviewMerged}
              />
            </div>
          ) : null}
          <ChecksList
            checks={row.checks}
            checksLoading={row.isRefreshing || isReadingChecks}
            checksRead={row.checksRead}
            checkDetailsContextKey={row.checkDetailsContextKey}
            onLoadCheckDetails={(check, options) => onLoadCheckDetails(row, check, options)}
            githubRepository={row.githubRepository ?? null}
            worktreeId={row.worktree.id}
            detailsStickySurface="card"
          />
        </div>
      ) : null}
    </div>
  )
})

function PrChecksRowHeader({ row }: { row: ParentPrChecksRow }): React.JSX.Element {
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <span className="truncate text-[13px] font-medium text-foreground">
        {row.worktree.displayName}
      </span>
      {row.reviewLabel ? (
        <span className="inline-flex shrink-0 items-center rounded border border-border px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
          {row.reviewLabel}
        </span>
      ) : null}
      {row.reviewState ? (
        <span
          className={cn(
            'shrink-0 rounded border px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide',
            prStateColor(row.reviewState)
          )}
        >
          {row.reviewState}
        </span>
      ) : null}
    </div>
  )
}
