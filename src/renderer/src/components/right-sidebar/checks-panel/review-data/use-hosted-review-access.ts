import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { githubProjectHost } from '#shared/github/projects/project-identity'
import type { GitHubRepositoryIdentity } from '#shared/github/repositories/repository-identity'
import type { Repo } from '#shared/repository/repo-types'
import type {
  HostedReviewLabel,
  HostedReviewPropertiesParams
} from '#shared/rpc-contract/source-control/hosted-review-params'
import type { HostedReviewInfo } from '#shared/source-control/hosted-review/hosted-review-contracts'
import {
  getHostedReviewPropertiesCacheKey,
  getHostedReviewPropertiesVersion,
  hostedReviewPropertiesCache,
  patchHostedReviewPropertiesLabels,
  readHostedReviewPropertiesCached,
  subscribeHostedReviewPropertiesKey,
  type HostedReviewAccess
} from '@/runtime/source-control/reviews/hosted-review-properties-client'

type ReviewInput =
  | (Pick<
      HostedReviewInfo,
      'provider' | 'number' | 'state' | 'gitlabProject' | 'githubRepository'
    > & {
      updatedAt?: string
      headSha?: string
    })
  | null

const isForge = (provider: string | undefined) => provider === 'github' || provider === 'gitlab'

function extractTargetParts(
  review: ReviewInput,
  prRepo: GitHubRepositoryIdentity | null | undefined
) {
  const gh = review?.githubRepository ?? prRepo
  return {
    provider: review?.provider,
    num: review?.number,
    ghHost: gh ? githubProjectHost(gh.host) : null,
    ghOwner: gh?.owner ?? null,
    ghName: gh?.repo ?? null,
    glHost: review?.gitlabProject?.host ?? null,
    glPath: review?.gitlabProject?.path ?? null
  }
}

function buildAccessTarget(
  provider: string | undefined,
  num: number | undefined,
  ghHost: string | null,
  ghOwner: string | null,
  ghName: string | null,
  glHost: string | null,
  glPath: string | null
): HostedReviewPropertiesParams['target'] | null {
  if (provider === 'github' && num !== undefined && ghHost && ghOwner && ghName) {
    return {
      provider: 'github',
      number: num,
      prRepo: { host: ghHost, owner: ghOwner, repo: ghName }
    }
  }
  if (provider === 'gitlab' && num !== undefined && glHost && glPath) {
    return { provider: 'gitlab', number: num, projectRef: { host: glHost, path: glPath } }
  }
  return null
}

function deriveAccessView(
  repo: Repo | null,
  review: ReviewInput,
  reviewKey: string | null,
  reviewVersion: string,
  visible: boolean,
  cachedEntry: ReturnType<typeof hostedReviewPropertiesCache.get>
) {
  const retirementToken =
    !visible || !reviewKey
      ? 0
      : !cachedEntry
        ? -1
        : !cachedEntry.pending &&
            !cachedEntry.error &&
            cachedEntry.reviewVersion !== reviewVersion &&
            cachedEntry.retiredSeq
          ? cachedEntry.retiredSeq
          : 0
  // Without an exact target there is nothing to ask, so the existing writes stay offered as before.
  const unresolved =
    Boolean(repo) && !reviewKey && repo?.kind !== 'folder' && isForge(review?.provider)
  const pending = Boolean(cachedEntry?.pending)
  const access: HostedReviewAccess | null = unresolved ? 'legacy' : (cachedEntry?.access ?? null)
  const error = Boolean(visible && reviewKey && cachedEntry && !pending && cachedEntry.error)
  const loading = Boolean(visible && reviewKey && !access && (pending || !cachedEntry?.error))
  return { retirementToken, access, error, loading }
}

/** The viewer's access to the exact review on its owner host, cached outside the component across revisits. */
export function useHostedReviewAccess(
  repo: Repo | null,
  review: ReviewInput,
  prRepo: GitHubRepositoryIdentity | null | undefined,
  visible: boolean
): {
  access: HostedReviewAccess | null
  error: boolean
  loading: boolean
  reload: () => void
  setLabels: (labels: HostedReviewLabel[]) => void
} {
  const { provider, num, ghHost, ghOwner, ghName, glHost, glPath } = extractTargetParts(
    review,
    prRepo
  )
  const target = useMemo(
    () => buildAccessTarget(provider, num, ghHost, ghOwner, ghName, glHost, glPath),
    [provider, num, ghHost, ghOwner, ghName, glHost, glPath]
  )
  const boundRepo = repo && repo.kind !== 'folder' ? repo : null
  const boundTarget = boundRepo ? target : null
  const reviewKey =
    boundRepo && boundTarget ? getHostedReviewPropertiesCacheKey(boundRepo, boundTarget) : null
  const { version: reviewVersion, hasFreshnessStamp } = getHostedReviewPropertiesVersion(review)
  const subscribeKey = visible ? reviewKey : null
  const cachedEntry = useSyncExternalStore(
    useCallback(
      (listener: () => void) => subscribeHostedReviewPropertiesKey(subscribeKey, listener),
      [subscribeKey]
    ),
    useCallback(
      () => (reviewKey ? hostedReviewPropertiesCache.get(reviewKey) : undefined),
      [reviewKey]
    )
  )
  const { retirementToken, access, error, loading } = deriveAccessView(
    repo,
    review,
    reviewKey,
    reviewVersion,
    visible,
    cachedEntry
  )
  const live = useRef({ repo: boundRepo, target: boundTarget })
  const lastReadInputRef = useRef<string | null>(null)
  useEffect(() => {
    live.current = { repo: boundRepo, target: boundTarget }
  })

  const readInput = JSON.stringify([visible, reviewKey, reviewVersion, hasFreshnessStamp])
  useEffect(() => {
    const inputChanged = lastReadInputRef.current !== readInput
    lastReadInputRef.current = readInput
    if (!inputChanged && !retirementToken) {
      return
    }
    const { repo: r, target: t } = live.current
    if (!visible || !reviewKey || !r || !t) {
      return
    }
    void readHostedReviewPropertiesCached(r, t, { reviewVersion, hasFreshnessStamp })
  }, [visible, reviewKey, reviewVersion, hasFreshnessStamp, readInput, retirementToken])

  // Bind callbacks to the originating review and account so async completions never hit a newer review.
  const reload = useCallback(() => {
    if (!boundRepo || !boundTarget) {
      return
    }
    void readHostedReviewPropertiesCached(boundRepo, boundTarget, {
      reviewVersion,
      hasFreshnessStamp,
      force: true
    })
  }, [boundRepo, boundTarget, reviewVersion, hasFreshnessStamp])

  // A confirmed save folds into the cached answer and retires any read started before the save.
  const setLabels = useCallback(
    (labels: HostedReviewLabel[]) => {
      if (!boundRepo || !boundTarget) {
        return
      }
      patchHostedReviewPropertiesLabels(boundRepo, boundTarget, labels)
    },
    [boundRepo, boundTarget]
  )

  return { access, error, loading, reload, setLabels }
}
