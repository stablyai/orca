import { canPublishMember } from './task-folder-review-session'
import { useEffect, useEffectEvent, useMemo, useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  ExternalLink,
  GitPullRequest,
  Loader2,
  RefreshCw,
  XCircle
} from 'lucide-react'
import type { TaskFolderSourceControlRoute } from '@/runtime/source-control/git/runtime-task-folder-client'
import type { TaskFolderMemberCheckout } from '../../../../../../shared/project/task-folder/task-folder-types'
import type { MultiRepoRepositoryStatus } from '../../../../../../shared/project/source-control/multi-repo-source-control-types'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { CheckStatus } from '../../../../../../shared/github/pull-requests/pull-request-types'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { openSystemHttpLink } from '@/lib/browser/navigation/http-link-routing'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

type MemberPrTarget = {
  canPush: boolean
  rootPath: string
  sourcePath: string
  displayName: string
  branch: string
}

type TaskFolderPrStatusBadgeProps = {
  route: TaskFolderSourceControlRoute
  repositories: readonly MultiRepoRepositoryStatus[]
  members: readonly TaskFolderMemberCheckout[]
  onPushAndPr?: (rootPath: string, displayName: string) => void
}

function aggregateCheckStatus(reviews: readonly HostedReviewInfo[]): CheckStatus {
  const active = reviews.filter((review) => review.state === 'open' || review.state === 'draft')
  if (active.length === 0) {
    return 'neutral'
  }
  if (active.some((review) => review.status === 'failure')) {
    return 'failure'
  }
  if (active.some((review) => review.status === 'pending')) {
    return 'pending'
  }
  if (active.every((review) => review.status === 'success')) {
    return 'success'
  }
  return 'neutral'
}

function CheckStatusIcon({ status }: { status: CheckStatus }): React.JSX.Element | null {
  if (status === 'success') {
    return <CheckCircle2 className="size-3 shrink-0 text-status-success" />
  }
  if (status === 'failure') {
    return <XCircle className="size-3 shrink-0 text-destructive" />
  }
  if (status === 'pending') {
    return <Clock className="size-3 shrink-0 text-status-warning-text" />
  }
  return null
}

export function TaskFolderPrStatusBadge({
  route,
  repositories,
  members,
  onPushAndPr
}: TaskFolderPrStatusBadgeProps): React.JSX.Element | null {
  const memberByCheckoutPath = useMemo(() => {
    const map = new Map<string, TaskFolderMemberCheckout>()
    for (const member of members) {
      map.set(member.checkoutPath, member)
    }
    return map
  }, [members])

  const targets = useMemo(
    () =>
      repositories
        .filter((repo) => Boolean(repo.branch && repo.branch !== 'HEAD'))
        .map((repo) => ({
          rootPath: repo.rootPath,
          sourcePath: memberByCheckoutPath.get(repo.rootPath)?.sourcePath ?? repo.rootPath,
          displayName: repo.displayName,
          canPush: canPublishMember(repo),
          branch: repo.branch ?? ''
        })),
    [repositories, memberByCheckoutPath]
  )

  if (!targets.length) {
    return null
  }

  // Scope pending requests, stale results and popover actions to one exact set of branches.
  return (
    <ReviewSummary
      key={JSON.stringify([
        route.hostId,
        route.worktreeId,
        targets.map(({ rootPath, sourcePath, branch }) => [rootPath, sourcePath, branch])
      ])}
      route={route}
      targets={targets}
      onPushAndPr={onPushAndPr}
    />
  )
}

function ReviewSummary({
  route,
  targets,
  onPushAndPr
}: Pick<TaskFolderPrStatusBadgeProps, 'route' | 'onPushAndPr'> & {
  targets: readonly MemberPrTarget[]
}): React.JSX.Element {
  const t = useTranslate()
  const [results, setResults] =
    useState<ReadonlyMap<string, { review: HostedReviewInfo | null; failed: boolean }>>()
  const [refreshing, setRefreshing] = useState(false)
  const [generation, refresh] = useState(0)
  const loadReviews = useEffectEvent(async (force: boolean) => {
    const fetchHostedReview = useAppStore.getState().fetchHostedReviewForBranch
    return Promise.all(
      targets.map(async (entry) => {
        try {
          const review = await fetchHostedReview(entry.sourcePath, entry.branch, {
            taskFolderRoute: route,
            admissionTier: 'status',
            ...(force ? { force: true, userRefresh: true } : {})
          })
          return [entry.rootPath, review] as const
        } catch {
          return [entry.rootPath, 'failed'] as const
        }
      })
    )
  })

  useEffect(() => {
    let cancelled = false
    void loadReviews(generation > 0).then((rows) => {
      if (!cancelled) {
        setResults(
          (previous) =>
            new Map(
              rows.map(([root, result]) => [
                root,
                {
                  failed: result === 'failed',
                  review: result === 'failed' ? (previous?.get(root)?.review ?? null) : result
                }
              ])
            )
        )
        setRefreshing(false)
      }
    })
    return () => {
      cancelled = true
    }
  }, [generation])

  const entries = targets.map((entry) => {
    const result = results?.get(entry.rootPath)
    return {
      ...entry,
      failed: result?.failed ?? false,
      review: result?.review ?? null
    }
  })
  const failed = entries.some((entry) => entry.failed)
  const pending = !results || refreshing
  const unavailable = t('components.integrations.statusUnavailable', 'Unavailable')
  const summary = t('sourceControl.multiRepo.prPopoverTitle', 'Pull requests')
  const presentReviews = entries
    .map((entry) => entry.review)
    .filter((review): review is HostedReviewInfo => review !== null && review.state !== 'closed')
  const rollupStatus = failed ? 'neutral' : aggregateCheckStatus(presentReviews)
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          size="xs-tight"
          variant="ghost-muted"
          title={t('sourceControl.multiRepo.prSummaryTooltip', 'Pull requests across repositories')}
          aria-busy={pending}
        >
          {pending ? (
            <Loader2 className="size-3 motion-safe:animate-spin" />
          ) : failed ? (
            <AlertCircle className="size-3 text-status-warning-text" aria-label={unavailable} />
          ) : rollupStatus === 'neutral' ? (
            <GitPullRequest className="size-3" />
          ) : (
            <CheckStatusIcon status={rollupStatus} />
          )}
          {failed || !results
            ? summary
            : t('sourceControl.multiRepo.prCountSummary', '{{open}}/{{total}} PRs', {
                open: presentReviews.length,
                total: entries.length
              })}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" tone="panel" className="w-72 max-w-[calc(100vw-1rem)]">
        <div className="flex items-center justify-between gap-2 border-b px-3 py-1.5">
          <span className="text-xs font-semibold">{summary}</span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={pending}
            onClick={() => {
              setRefreshing(true)
              refresh((value) => value + 1)
            }}
            aria-label={t('sourceControl.multiRepo.refreshPrs', 'Refresh pull requests')}
          >
            <RefreshCw className={cn('size-3', pending && 'motion-safe:animate-spin')} />
          </Button>
        </div>
        {failed && (
          <div
            role="status"
            className="flex items-start gap-2 border-b bg-status-warning-background px-3 py-2 text-2xs text-status-warning-text"
          >
            <AlertCircle className="mt-0.5 size-3 shrink-0" />
            {t('sourceControl.multiRepo.prRefreshFailed', 'Could not refresh pull request status.')}
          </div>
        )}
        <div className="scrollbar-sleek max-h-72 divide-y overflow-y-auto">
          {entries.map((entry) => (
            <div
              key={entry.rootPath}
              className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
            >
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium" title={entry.displayName}>
                  {entry.displayName}
                </div>
                <div
                  className="truncate font-mono text-2xs text-muted-foreground"
                  title={entry.branch}
                >
                  {entry.branch}
                </div>
              </div>
              {!results ? (
                <Loader2 className="size-3 motion-safe:animate-spin" />
              ) : entry.failed && (!entry.review || entry.review.state === 'closed') ? (
                <span className="text-2xs text-status-warning-text">{unavailable}</span>
              ) : entry.review && entry.review.state !== 'closed' ? (
                <Button
                  type="button"
                  size="xs-tight"
                  variant="ghost"
                  onClick={() => {
                    if (entry.review?.url) {
                      void openSystemHttpLink(entry.review.url)
                    }
                  }}

                  title={entry.review.title}
                >
                  {entry.failed ? (
                    <AlertCircle
                      className="size-3 text-status-warning-text"
                      aria-label={unavailable}
                    />
                  ) : (
                    <CheckStatusIcon status={entry.review.status} />
                  )}
                  <span className="font-mono">#{entry.review.number}</span>
                  <ExternalLink className="size-2.5 opacity-75" />
                </Button>
              ) : onPushAndPr ? (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={pending || !entry.canPush}
                  onClick={() => onPushAndPr(entry.rootPath, entry.displayName)}
                >
                  {t('sourceControl.multiRepo.pushPr', 'Push & PR')}
                </Button>
              ) : (
                <span className="text-2xs text-muted-foreground">
                  {t('sourceControl.multiRepo.noPr', 'No PR')}
                </span>
              )}
            </div>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}
