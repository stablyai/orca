import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CheckCircle2, Clock, ExternalLink, GitPullRequest, RefreshCw, XCircle } from 'lucide-react'
import { toast } from 'sonner'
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

type MemberPrEntry = {
  rootPath: string
  sourcePath: string
  displayName: string
  branch: string
  review: HostedReviewInfo | null
}

type TaskFolderPrStatusBadgeProps = {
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
  repositories,
  members,
  onPushAndPr
}: TaskFolderPrStatusBadgeProps): React.JSX.Element | null {
  const t = useTranslate()
  const [reviewsByRoot, setReviewsByRoot] = useState<Record<string, HostedReviewInfo | null>>({})
  const [refreshing, setRefreshing] = useState(false)
  const requestSeqRef = useRef(0)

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
          branch: repo.branch ?? ''
        })),
    [repositories, memberByCheckoutPath]
  )

  const targetsRef = useRef(targets)
  useEffect(() => {
    targetsRef.current = targets
  }, [targets])

  const targetKey = useMemo(
    () => targets.map((entry) => `${entry.sourcePath}::${entry.branch}`).join('|'),
    [targets]
  )

  const loadReviews = useCallback(
    async (force: boolean): Promise<void> => {
      const currentTargets = targetsRef.current
      const seq = ++requestSeqRef.current
      if (currentTargets.length === 0) {
        setReviewsByRoot({})
        return
      }
      setRefreshing(true)
      const fetchHostedReview = useAppStore.getState().fetchHostedReviewForBranch
      let failedCount = 0
      const results = await Promise.all(
        currentTargets.map(async (entry) => {
          try {
            const review = await fetchHostedReview(entry.sourcePath, entry.branch, {
              admissionTier: 'status',
              ...(force ? { force: true, userRefresh: true } : {})
            })
            return { rootPath: entry.rootPath, ok: true as const, review }
          } catch {
            failedCount += 1
            return { rootPath: entry.rootPath, ok: false as const, review: null }
          }
        })
      )
      if (requestSeqRef.current !== seq) {
        return
      }
      setReviewsByRoot((prev) => {
        const next: Record<string, HostedReviewInfo | null> = {}
        for (const item of results) {
          next[item.rootPath] = item.ok ? item.review : (prev[item.rootPath] ?? null)
        }
        return next
      })
      if (force && failedCount > 0) {
        toast.error(
          t('sourceControl.multiRepo.prRefreshFailed', 'Could not refresh pull request status.')
        )
      }
      setRefreshing(false)
    },
    [t]
  )

  useEffect(() => {
    let cancelled = false
    const seq = ++requestSeqRef.current
    const currentTargets = targetsRef.current
    if (currentTargets.length === 0) {
      setReviewsByRoot({})
      return
    }
    const fetchHostedReview = useAppStore.getState().fetchHostedReviewForBranch
    void Promise.all(
      currentTargets.map(async (entry) => {
        try {
          const review = await fetchHostedReview(entry.sourcePath, entry.branch, {
            admissionTier: 'status'
          })
          return [entry.rootPath, review] as const
        } catch {
          return [entry.rootPath, null] as const
        }
      })
    ).then((results) => {
      if (!cancelled && requestSeqRef.current === seq) {
        setReviewsByRoot(Object.fromEntries(results))
      }
    })
    return () => {
      cancelled = true
    }
  }, [targetKey])

  if (targets.length === 0) {
    return null
  }

  const entries: MemberPrEntry[] = targets.map((entry) => ({
    ...entry,
    review: reviewsByRoot[entry.rootPath] ?? null
  }))
  const presentReviews = entries
    .map((entry) => entry.review)
    .filter((review): review is HostedReviewInfo => review !== null && review.state !== 'closed')
  const prCount = presentReviews.length
  const totalCount = entries.length
  const rollupStatus = aggregateCheckStatus(presentReviews)

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            'inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-2xs font-medium transition-colors',
            rollupStatus === 'failure'
              ? 'border-destructive/35 bg-destructive/10 text-destructive hover:bg-destructive/15'
              : rollupStatus === 'pending'
                ? 'border-status-warning-border bg-status-warning-background text-status-warning-text'
                : rollupStatus === 'success'
                  ? 'border-status-success-border bg-status-success-background text-status-success'
                  : 'border-border/70 bg-muted/40 text-muted-foreground hover:bg-accent/50 hover:text-foreground'
          )}
          title={t('sourceControl.multiRepo.prSummaryTooltip', 'Pull requests across repositories')}
        >
          <GitPullRequest className="size-3 shrink-0" />
          <span className="tabular-nums">
            {t('sourceControl.multiRepo.prCountSummary', '{{open}}/{{total}} PRs', {
              open: prCount,
              total: totalCount
            })}
          </span>
          <CheckStatusIcon status={rollupStatus} />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-foreground">
            {t('sourceControl.multiRepo.prPopoverTitle', 'Pull requests')}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={refreshing}
            onClick={() => void loadReviews(true)}
            aria-label={t('sourceControl.multiRepo.refreshPrs', 'Refresh pull requests')}
          >
            <RefreshCw className={cn('size-3', refreshing && 'animate-spin')} />
          </Button>
        </div>
        <div className="space-y-1.5">
          {entries.map((entry) => (
            <div
              key={entry.rootPath}
              className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-muted/20 px-2 py-1.5 text-xs"
            >
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium text-foreground">{entry.displayName}</div>
                <div className="truncate font-mono text-2xs text-muted-foreground">
                  {entry.branch}
                </div>
              </div>
              {entry.review && entry.review.state !== 'closed' ? (
                <button
                  type="button"
                  onClick={() => {
                    if (entry.review?.url) {
                      void openSystemHttpLink(entry.review.url)
                    }
                  }}
                  className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-mono text-2xs font-medium text-primary hover:bg-accent"
                  title={entry.review.title}
                >
                  <CheckStatusIcon status={entry.review.status} />
                  <span>#{entry.review.number}</span>
                  <ExternalLink className="size-2.5 opacity-75" />
                </button>
              ) : onPushAndPr ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => onPushAndPr(entry.rootPath, entry.displayName)}
                >
                  {t('sourceControl.multiRepo.createPrShort', 'Create PR')}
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
