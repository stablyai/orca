import { useEffect, useRef, useState } from 'react'
import {
  HostedReviewRefreshSupersededError,
  HostedReviewRefreshUnavailableError,
  hostedReviewRefreshIdentity
} from '@/store/slices/hosted-review/hosted-review-refresh-guard'
import { CircleCheck, CircleDashed, CircleX, ExternalLink, LoaderCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'
import {
  bitbucketBuildWebUrl,
  type BitbucketBuild
} from '../../../../../../shared/bitbucket/build-status'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'

export function BitbucketChecks({
  review,
  onRefresh,
  worktreeId,
  providerReadGeneration
}: {
  review: HostedReviewInfo
  providerReadGeneration?: number
  worktreeId?: string | null
  onRefresh: () => Promise<unknown>
}) {
  const t = useTranslate()
  const identity = hostedReviewRefreshIdentity(review)
  const attemptRef = useRef(0)
  const [refresh, setRefresh] = useState<{
    identity: string
    generation: number
    state: 'loading' | 'failed' | 'unavailable'
  } | null>(null)
  useEffect(
    () => () => {
      attemptRef.current += 1
    },
    [identity]
  )
  const currentRefresh = refresh?.identity === identity ? refresh : null
  const refreshing = currentRefresh?.state === 'loading'
  const builds = review.bitbucketBuilds
  const unavailableBuilds = builds?.readState === 'unavailable'
  const feedback =
    !unavailableBuilds &&
    currentRefresh &&
    !refreshing &&
    (!review.headSha?.trim() ||
      !builds ||
      (providerReadGeneration ?? 0) <= currentRefresh.generation)
      ? currentRefresh.state
      : null
  const reviewLabel = t('bitbucketChecks.review', 'Bitbucket PR #{{number}}', {
    number: review.number
  })
  const reviewUrl = bitbucketBuildWebUrl(review.url)
  return (
    <div className="flex-1 overflow-auto scrollbar-sleek">
      <div className="space-y-2 border-b border-border px-3 py-3">
        <div className="flex items-center justify-between gap-2">
          {reviewUrl ? (
            <a
              className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              href={reviewUrl}
              onClick={(event) => openAppHttpLinkFromAnchor(event, worktreeId)}
            >
              {reviewLabel}
              <ExternalLink className="size-3" />
            </a>
          ) : (
            <span className="text-xs text-muted-foreground">{reviewLabel}</span>
          )}
          <Button
            variant="ghost"
            size="xs"
            className="w-20"
            disabled={refreshing}
            aria-busy={refreshing}
            onClick={() => {
              const attempt = ++attemptRef.current
              const pending = { identity, generation: providerReadGeneration ?? 0 }
              setRefresh({ ...pending, state: 'loading' })
              const finish = (state: 'failed' | 'unavailable') => {
                if (attempt === attemptRef.current) {
                  setRefresh({ ...pending, state })
                }
              }
              void onRefresh().then(
                () => finish('unavailable'),
                (error: unknown) =>
                  finish(
                    error instanceof HostedReviewRefreshSupersededError ||
                      error instanceof HostedReviewRefreshUnavailableError
                      ? 'unavailable'
                      : 'failed'
                  )
              )
            }}
          >
            {refreshing
              ? t('bitbucketChecks.refreshing', 'Refreshing…')
              : t('bitbucketChecks.refresh', 'Refresh')}
          </Button>
        </div>
        <div className="text-sm font-medium">{review.title}</div>
      </div>
      {unavailableBuilds && (
        <div role="status" className="px-3 py-2 text-xs text-destructive">
          {builds.values.length > 0
            ? t(
                'bitbucketChecks.buildReadRetained',
                'Could not load builds. Showing the last reported builds for this commit.'
              )
            : t(
                'bitbucketChecks.buildReadUnavailable',
                'Builds could not be loaded for this commit.'
              )}
        </div>
      )}
      {feedback && (
        <div
          role="status"
          className={
            feedback === 'failed'
              ? 'px-3 py-2 text-xs text-destructive'
              : 'px-3 py-2 text-xs text-muted-foreground'
          }
        >
          {feedback === 'failed'
            ? t(
                'bitbucketChecks.refreshFailed',
                'Could not refresh builds. Showing the last reported results.'
              )
            : t(
                'bitbucketChecks.refreshUnavailable',
                'Fresh build results are unavailable. Showing the last reported results.'
              )}
        </div>
      )}
      {unavailableBuilds ? null : !builds || !builds.complete ? (
        <div
          role="status"
          className="border-b border-border px-3 py-2 text-xs text-muted-foreground"
        >
          {t(
            'bitbucketChecks.incomplete',
            'Build results are incomplete. More builds may be pending or failing.'
          )}
        </div>
      ) : builds.values.length === 0 ? (
        <div className="px-3 py-4 text-xs text-muted-foreground">
          {t('bitbucketChecks.empty', 'No builds reported for this commit.')}
        </div>
      ) : null}
      {builds?.values.slice(0, 500).map((build) => (
        <BuildRow key={build.id} build={build} worktreeId={worktreeId} />
      ))}
    </div>
  )
}

function BuildRow({ build, worktreeId }: { build: BitbucketBuild; worktreeId?: string | null }) {
  const t = useTranslate()
  const states = {
    SUCCESSFUL: t('bitbucketChecks.success', 'Passed'),
    FAILED: t('bitbucketChecks.failure', 'Failed'),
    ERROR: t('bitbucketChecks.error', 'Error'),
    STOPPED: t('bitbucketChecks.stopped', 'Stopped'),
    INPROGRESS: t('bitbucketChecks.running', 'Running'),
    PENDING: t('bitbucketChecks.pending', 'Pending'),
    UNKNOWN: t('bitbucketChecks.unknown', 'Unknown')
  }
  const Icon =
    build.state === 'SUCCESSFUL'
      ? CircleCheck
      : build.state === 'FAILED' || build.state === 'ERROR'
        ? CircleX
        : build.state === 'INPROGRESS' || build.state === 'PENDING'
          ? LoaderCircle
          : CircleDashed
  const color =
    build.state === 'SUCCESSFUL'
      ? 'text-status-success'
      : build.state === 'FAILED' || build.state === 'ERROR'
        ? 'text-destructive'
        : build.state === 'INPROGRESS' || build.state === 'PENDING'
          ? 'text-status-warning-text'
          : 'text-muted-foreground'
  const url = bitbucketBuildWebUrl(build.url)
  const origin = url ? new URL(url).origin : null
  const content = (
    <>
      <Icon className={`size-3.5 shrink-0 ${color}`} />
      <span className="min-w-0 flex-1">
        <bdi dir="auto" className="block break-words text-xs">
          {build.name}
        </bdi>
        {origin && (
          <bdi dir="ltr" className="block break-all font-mono text-2xs text-muted-foreground">
            {origin}
          </bdi>
        )}
      </span>
      <span className="shrink-0 text-2xs text-muted-foreground">
        {states[build.state] ?? states.UNKNOWN}
      </span>
      {url && <ExternalLink className="size-3 shrink-0 text-muted-foreground" />}
    </>
  )
  const className = 'flex min-w-0 items-center gap-2 border-b border-border px-3 py-2'
  return url ? (
    <a
      href={url}
      onClick={(event) => openAppHttpLinkFromAnchor(event, worktreeId)}
      className={`${className} hover:bg-accent/40`}
    >
      {content}
    </a>
  ) : (
    <div className={className}>{content}</div>
  )
}
