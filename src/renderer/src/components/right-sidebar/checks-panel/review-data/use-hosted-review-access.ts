import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import { githubProjectHost } from '../../../../../../shared/github/projects/project-identity'
import type { GitHubRepositoryIdentity } from '../../../../../../shared/github/repositories/repository-identity'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type {
  HostedReviewLabel,
  HostedReviewPropertiesParams
} from '../../../../../../shared/rpc-contract/source-control/hosted-review-params'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import {
  getHostedReviewPropertiesCacheKey,
  getHostedReviewPropertiesVersion,
  hostedReviewPropertiesCache,
  patchHostedReviewPropertiesLabels,
  readHostedReviewPropertiesCached,
  subscribeHostedReviewPropertiesCache,
  type HostedReviewAccess
} from '@/runtime/source-control/reviews/hosted-review-properties-client'

export type { HostedReviewAccess }

const isForge = (provider: string | undefined) => provider === 'github' || provider === 'gitlab'

function accessTarget(
  review: Pick<
    HostedReviewInfo,
    'provider' | 'number' | 'gitlabProject' | 'githubRepository'
  > | null,
  livePrRepo: GitHubRepositoryIdentity | null | undefined
): HostedReviewPropertiesParams['target'] | null {
  const prRepo = review?.githubRepository ?? livePrRepo
  if (review?.provider === 'github' && prRepo) {
    const { owner, repo } = prRepo
    return {
      provider: 'github',
      number: review.number,
      prRepo: { host: githubProjectHost(prRepo.host), owner, repo }
    }
  }
  if (review?.provider === 'gitlab' && review.gitlabProject) {
    return { provider: 'gitlab', number: review.number, projectRef: review.gitlabProject }
  }
  return null
}

/** The viewer's access to the exact review on its owner host, cached outside the component across revisits. */
export function useHostedReviewAccess(
  repo: Repo | null,
  review:
    | (Pick<
        HostedReviewInfo,
        'provider' | 'number' | 'state' | 'gitlabProject' | 'githubRepository'
      > & {
        updatedAt?: string
        headSha?: string
      })
    | null,
  prRepo: GitHubRepositoryIdentity | null | undefined,
  visible: boolean
): {
  access: HostedReviewAccess | null
  error: boolean
  loading: boolean
  reload: () => void
  setLabels: (labels: HostedReviewLabel[]) => void
} {
  const target = accessTarget(review, prRepo)
  const reviewKey =
    repo && target && repo.kind !== 'folder'
      ? getHostedReviewPropertiesCacheKey(repo, target)
      : null
  const { version: reviewVersion, hasFreshnessStamp } = getHostedReviewPropertiesVersion(review)
  const cachedEntry = useSyncExternalStore(
    subscribeHostedReviewPropertiesCache,
    useCallback(
      () => (reviewKey ? hostedReviewPropertiesCache.get(reviewKey) : undefined),
      [reviewKey]
    )
  )
  const hasEntry = cachedEntry !== undefined
  const live = useRef({ repo, target, reviewVersion, hasFreshnessStamp })
  useEffect(() => {
    live.current = { repo, target, reviewVersion, hasFreshnessStamp }
  })

  useEffect(() => {
    const { repo: r, target: t, reviewVersion: version, hasFreshnessStamp: stamped } = live.current
    if (!visible || !reviewKey || !r || !t) {
      return
    }
    void readHostedReviewPropertiesCached(r, t, {
      reviewVersion: version,
      hasFreshnessStamp: stamped
    })
  }, [visible, reviewKey, reviewVersion, hasFreshnessStamp, hasEntry])

  const reload = useCallback(() => {
    const { repo: r, target: t, reviewVersion: version, hasFreshnessStamp: stamped } = live.current
    if (!r || !t || r.kind === 'folder') {
      return
    }
    void readHostedReviewPropertiesCached(r, t, {
      reviewVersion: version,
      hasFreshnessStamp: stamped,
      force: true
    })
  }, [])

  // A confirmed save folds into the cached answer and retires any read started before the save.
  const setLabels = useCallback((labels: HostedReviewLabel[]) => {
    const { repo: r, target: t } = live.current
    if (!r || !t || r.kind === 'folder') {
      return
    }
    patchHostedReviewPropertiesLabels(r, t, labels)
  }, [])

  // Without an exact target there is nothing to ask, so the existing writes stay offered as before.
  const unresolved =
    Boolean(repo) && !reviewKey && repo?.kind !== 'folder' && isForge(review?.provider)
  const pending = Boolean(cachedEntry?.pending)
  const access = unresolved ? 'legacy' : (cachedEntry?.access ?? null)
  const error = Boolean(visible && reviewKey && cachedEntry && !pending && cachedEntry.error)
  const loading = Boolean(visible && reviewKey && !access && (pending || !cachedEntry?.error))
  return {
    access,
    error,
    loading,
    reload,
    setLabels
  }
}
