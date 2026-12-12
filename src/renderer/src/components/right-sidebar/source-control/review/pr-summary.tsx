import React from 'react'
import { CheckCircle2, CircleX, Clock, MessageSquare, Wrench } from 'lucide-react'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { ProviderCheckSummary } from '../../../../../../shared/github/pull-requests/pull-request-types'
import { ReviewIcon } from '@/components/github/review-status-icon'
import { getCheckCountChips, type PRCheckCounts } from '@/components/github/pr-check-counts'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { useAppStore } from '@/store/index'
import {
  prCommentsCacheSuffix,
  sourceScopedRepoCacheKey
} from '@/store/github/cache/cache-identity'
import { toSourceControlRowOpenEvent, type SourceControlRowOpenEvent } from '../listing/split-open'

function countsFromSummary(summary: ProviderCheckSummary | undefined): PRCheckCounts {
  const cancelled = summary?.cancelled ?? 0
  const needsAction = summary?.actionRequired ?? 0
  return {
    passing: summary?.passed ?? 0,
    failing: Math.max(0, (summary?.failed ?? 0) - cancelled),
    cancelled,
    needsAction,
    pending: Math.max(0, (summary?.pending ?? 0) - needsAction),
    neutral: summary?.neutral ?? 0
  }
}

export function useCachedPRCommentCount(
  review: HostedReviewInfo,
  repoId: string | null | undefined,
  repoPath: string | null | undefined
): number {
  return useAppStore((s) => {
    if (review.provider !== 'github') {
      return 0
    }
    const repo = repoId ? s.repos.find((entry) => entry.id === repoId) : undefined
    const effectiveRepoPath = repo?.path ?? repoPath
    if (!effectiveRepoPath) {
      return 0
    }
    const cacheKey = sourceScopedRepoCacheKey(
      effectiveRepoPath,
      repoId ?? undefined,
      prCommentsCacheSuffix(review.number, review.githubRepository),
      s.settings,
      repo?.connectionId,
      repo?.executionHostId
    )
    return s.commentsCache[cacheKey]?.data?.length ?? 0
  })
}

export function SourceControlPRSummary({
  review,
  worktreeId,
  repoId,
  repoPath,
  commentCountOverride,
  showAiActions = true,
  onOpenPRTab,
  onFixChecks
}: {
  review: HostedReviewInfo
  worktreeId: string
  repoId?: string | null
  repoPath?: string | null
  commentCountOverride?: number
  showAiActions?: boolean
  onOpenPRTab: (event?: SourceControlRowOpenEvent) => void
  onFixChecks: (event?: SourceControlRowOpenEvent) => void
}): React.JSX.Element {
  const t = useTranslate()
  const cachedCommentCount = useCachedPRCommentCount(review, repoId, repoPath)
  const commentCount = commentCountOverride ?? cachedCommentCount
  const supportsPrTab = review.provider === 'github' || review.provider === 'gitlab'
  const numberLabel = `${review.provider === 'gitlab' ? 'MR ' : ''}#${review.number}`
  const isClosedOrMerged = review.state === 'merged' || review.state === 'closed'
  const counts = countsFromSummary(review.checksSummary)
  const failedTotal = counts.failing + counts.cancelled
  const pendingTotal = counts.pending + counts.needsAction
  const passingTotal = counts.passing
  const hasAnyCount = failedTotal > 0 || pendingTotal > 0 || passingTotal > 0
  const hasFailure = failedTotal > 0 || (!review.checksSummary && review.status === 'failure')
  const showFix = !isClosedOrMerged && supportsPrTab && showAiActions && hasFailure
  const breakdownChips = getCheckCountChips(counts, t)

  const handleOpen = (event: React.MouseEvent | React.KeyboardEvent) => {
    if (!supportsPrTab) {
      openAppHttpLink(review.url, {
        worktreeId,
        event: 'metaKey' in event ? event : undefined
      })
      return
    }
    onOpenPRTab(toSourceControlRowOpenEvent(event))
  }

  return (
    <div
      role="button"
      tabIndex={0}
      data-testid="source-control-pr-summary"
      className="group cursor-pointer border-b border-border px-3 py-2 text-left transition-colors hover:bg-accent/40 focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring"
      onClick={handleOpen}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          handleOpen(event)
        }
      }}
    >
      <div className="flex items-start gap-1.5">
        <ReviewIcon
          review={review}
          showChecks={false}
          className="mt-0.5 size-3.5 shrink-0"
          aria-hidden="true"
        />
        <span className="line-clamp-2 min-w-0 flex-1 text-[12.5px] font-medium leading-[1.35] text-foreground">
          {review.title}
        </span>
      </div>

      <div className="mt-1 flex min-w-0 items-center gap-2 pl-5 text-[11.5px] leading-none text-muted-foreground tabular-nums">
        <span className="shrink-0">{numberLabel}</span>

        {review.state === 'merged' ? (
          <span className="min-w-0 truncate">
            {review.baseRefName
              ? t('sourceControl.prSummary.mergedInto', '· Merged into {{base}}', {
                  base: review.baseRefName
                })
              : t('sourceControl.prSummary.merged', '· Merged')}
          </span>
        ) : review.state === 'closed' ? (
          <span className="min-w-0 truncate">
            {t('sourceControl.prSummary.closed', '· Closed')}
          </span>
        ) : (
          <>
            {hasAnyCount ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex shrink-0 items-center gap-2">
                    {failedTotal > 0 ? (
                      <span className="inline-flex items-center gap-0.5 text-destructive">
                        <CircleX className="size-3" aria-hidden="true" />
                        <span>{failedTotal}</span>
                      </span>
                    ) : null}
                    {pendingTotal > 0 ? (
                      <span className="inline-flex items-center gap-0.5 text-amber-500">
                        <Clock className="size-3" aria-hidden="true" />
                        <span>{pendingTotal}</span>
                      </span>
                    ) : null}
                    {passingTotal > 0 ? (
                      <span className="inline-flex items-center gap-0.5 text-emerald-500">
                        <CheckCircle2 className="size-3" aria-hidden="true" />
                        <span>{passingTotal}</span>
                      </span>
                    ) : null}
                  </span>
                </TooltipTrigger>
                {breakdownChips.length > 0 ? (
                  <TooltipContent side="bottom" sideOffset={6}>
                    {breakdownChips.map((chip) => chip.label).join(' · ')}
                  </TooltipContent>
                ) : null}
              </Tooltip>
            ) : null}

            {commentCount > 0 ? (
              <span
                className="inline-flex shrink-0 items-center gap-0.5"
                title={t('sourceControl.prSummary.commentsCount', '{{count}} comments', {
                  count: commentCount,
                  defaultValue_one: '{{count}} comment'
                })}
              >
                <MessageSquare className="size-3" aria-hidden="true" />
                <span>{commentCount}</span>
              </span>
            ) : null}

            {showFix ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                data-testid="source-control-pr-summary-fix"
                className="ml-auto h-5 shrink-0 gap-1 px-1.5 text-[11px]"
                onClick={(event) => {
                  event.stopPropagation()
                  onFixChecks(toSourceControlRowOpenEvent(event))
                }}
              >
                <Wrench className="size-3" aria-hidden="true" />
                {t('sourceControl.prSummary.fix', 'Fix')}
              </Button>
            ) : null}
          </>
        )}
      </div>
    </div>
  )
}
