import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import { CACHE_TTL } from '@/store/github/cache/cache-policy'
import { githubProjectHost } from '#shared/github/projects/project-identity'
import type { GitHubRepositoryIdentity } from '#shared/github/repositories/repository-identity'
import { resolveGitHubWorkItemTarget } from '#shared/github/work-items/work-item-target'
import type { Repo } from '#shared/repository/repo-types'
import type { HostedReviewLabel } from '#shared/rpc-contract/source-control/hosted-review-params'
import type { HostedReviewInfo } from '#shared/source-control/hosted-review/hosted-review-contracts'
import {
  getHostedReviewPropertiesCacheKey,
  hasVisibleHostedReviewAccessReader,
  hostedReviewAccessCache,
  markHostedReviewChanged,
  saveHostedReviewAccessLabels,
  startHostedReviewAccessRead,
  subscribeHostedReviewAccess,
  type HostedReviewAccess,
  type HostedReviewAccessTarget,
  type HostedReviewCard
} from './hosted-review-access-cache'

type AccessReview = Pick<HostedReviewInfo, 'provider' | 'number' | 'url' | 'state'> &
  Partial<
    Pick<HostedReviewInfo, 'updatedAt' | 'headSha' | 'gitlabProject' | 'githubRepository'>
  > & { prRepo?: GitHubRepositoryIdentity }

export type ExactHostedReview = {
  /** Names the host, account and exact review, so one review's edits never reach another. */
  reviewKey: string
  repo: Repo
  target: HostedReviewAccessTarget
}

const NOOP_UNSUBSCRIBE = () => {}

function resolveAccessTarget(review: AccessReview): HostedReviewAccessTarget | null {
  const { provider, number, url, gitlabProject } = review
  if (provider === 'gitlab') {
    return gitlabProject ? { provider, number, projectRef: gitlabProject } : null
  }
  if (provider !== 'github') {
    return null
  }
  const prRepo = review.githubRepository ?? review.prRepo
  const repository = resolveGitHubWorkItemTarget({ type: 'pr', number, url, prRepo })?.repository
  return repository
    ? {
        provider,
        number,
        prRepo: {
          host: githubProjectHost(repository.host),
          owner: repository.owner,
          repo: repository.repo
        }
      }
    : null
}

/** An older copy of the card never counts as a change, so two open views can't keep re-reading. */
function didReviewMove(card: HostedReviewCard, readFor: HostedReviewCard): boolean {
  const ageGap = Date.parse(card.updatedAt ?? '') - Date.parse(readFor.updatedAt ?? '')
  if (ageGap) {
    return ageGap > 0
  }
  const headMoved = Boolean(card.headSha && readFor.headSha && card.headSha !== readFor.headSha)
  return headMoved || card.state !== readFor.state
}

/** Refresh re-reads access only while a visible view shows this exact review. */
export function refreshVisibleHostedReviewAccess(repo: Repo, review: AccessReview): void {
  const target = resolveAccessTarget(review)
  if (
    target &&
    hasVisibleHostedReviewAccessReader(getHostedReviewPropertiesCacheKey(repo, target))
  ) {
    void startHostedReviewAccessRead(repo, target, review, true)
  }
}

/** What the signed-in person may do with this exact review, kept between visits. */
export function useHostedReviewAccess(
  repo: Repo | null,
  review: AccessReview | null,
  visible: boolean
): {
  access: HostedReviewAccess | null
  /** When `access` was read. */
  readAt: number
  /** The exact review every read and save goes to; null when its repository is unknown. */
  exact: ExactHostedReview | null
  /** The last read failed; `access` is then what an earlier read found, if any. */
  error: boolean
  /** Why it failed; may be empty. */
  errorMessage: string
  loading: boolean
  /** Refresh or Retry: reads now, in place of a running read. */
  reload: () => void
  /** After a save: owes one read, however often it is called before that read starts. */
  onChanged: () => void
  setLabels: (labels: HostedReviewLabel[]) => void
} {
  const onForge = Boolean(
    repo &&
    repo.kind !== 'folder' &&
    (review?.provider === 'github' || review?.provider === 'gitlab')
  )
  const target = onForge && review ? resolveAccessTarget(review) : null
  const key = repo && target ? getHostedReviewPropertiesCacheKey(repo, target) : null
  const visibleKey = visible ? key : null
  const entry = useSyncExternalStore(
    useCallback(
      (onChange: () => void) =>
        visibleKey ? subscribeHostedReviewAccess(visibleKey, onChange) : NOOP_UNSUBSCRIBE,
      [visibleKey]
    ),
    useCallback(() => (key ? hostedReviewAccessCache.get(key) : undefined), [key])
  )

  const live = useRef({ repo, target, review })
  useEffect(() => {
    live.current = { repo, target, review }
  })
  const shownKey = useRef<string | null>(null)
  const isReadOwed = Boolean(visibleKey && (!entry || (entry.rereadOwed && !entry.pending)))
  useEffect(() => {
    const isNewVisit = shownKey.current !== visibleKey
    shownKey.current = visibleKey
    const { repo, target, review } = live.current
    if (!visibleKey || !repo || !target || !review) {
      return
    }
    const current = hostedReviewAccessCache.get(visibleKey)
    // A failed read is retried on the next visit, never in a loop while the view stays open.
    const staleVisit =
      isNewVisit &&
      current &&
      !current.pending &&
      (current.failed !== undefined ||
        current.access === 'legacy' ||
        Date.now() - current.fetchedAt > CACHE_TTL)
    const owed = !current || (current.rereadOwed && !current.pending)
    if (owed || staleVisit || didReviewMove(review, current.card)) {
      void startHostedReviewAccessRead(repo, target, review)
    }
  }, [visibleKey, isReadOwed, review?.state, review?.updatedAt, review?.headSha])

  // Both are bound to the review they were made for, so a save that lands after switching stays with it.
  const reload = useCallback(() => {
    const target = key && review ? resolveAccessTarget(review) : null
    if (repo && target && review) {
      void startHostedReviewAccessRead(repo, target, review, true)
    }
  }, [key, repo, review])
  const onChanged = useCallback(() => {
    const target = key && review ? resolveAccessTarget(review) : null
    if (key && repo && target) {
      markHostedReviewChanged(key, repo, target)
    }
  }, [key, repo, review])
  const setLabels = useCallback(
    (labels: HostedReviewLabel[]) => {
      if (key) {
        saveHostedReviewAccessLabels(key, labels)
      }
    },
    [key]
  )

  const failed = entry?.failed !== undefined && !entry.pending
  // Without an exact address there is nothing to ask, so the writes offered today stay offered.
  const access = onForge && !key ? 'legacy' : (entry?.access ?? null)
  return {
    access,
    readAt: entry?.fetchedAt ?? 0,
    exact: repo && target && key ? { reviewKey: key, repo, target } : null,
    error: failed,
    errorMessage: entry?.failed ?? '',
    loading: Boolean(visibleKey && !access && !failed),
    reload,
    onChanged,
    setLabels
  }
}
