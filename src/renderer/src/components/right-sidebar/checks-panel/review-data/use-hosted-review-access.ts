import { useCallback, useEffect, useRef, useState } from 'react'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { githubProjectHost } from '../../../../../../shared/github/projects/project-identity'
import type { GitHubRepositoryIdentity } from '../../../../../../shared/github/repositories/repository-identity'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type {
  HostedReviewLabel,
  HostedReviewPropertiesParams,
  HostedReviewPropertiesResult
} from '../../../../../../shared/rpc-contract/source-control/hosted-review-params'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import {
  HostedReviewUpdateRequiredError,
  readHostedReviewProperties
} from '@/runtime/source-control/reviews/hosted-review-properties-client'

export type HostedReviewAccess = HostedReviewPropertiesResult | 'legacy'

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

/** The viewer's access to the exact review on its owner host, re-read when the review's state changes. */
export function useHostedReviewAccess(
  repo: Repo | null,
  review: Pick<
    HostedReviewInfo,
    'provider' | 'number' | 'state' | 'gitlabProject' | 'githubRepository'
  > | null,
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
      ? JSON.stringify([getRepoExecutionHostId(repo), repo.id, target])
      : null
  // Merged reviews still read it: their labels stay editable.
  const reqKey = visible && reviewKey ? `${reviewKey}:${review?.state}` : null
  const [st, setSt] = useState<{
    key: string | null
    access: HostedReviewAccess | null
    error: boolean
  }>({ key: null, access: null, error: false })
  const [nonce, setNonce] = useState(0)
  const live = useRef({ repo, target })
  const fetched = useRef<string | null>(null)
  // Bumped synchronously by reload and setLabels, so a read already in flight can't land after them.
  const generation = useRef(0)
  useEffect(() => {
    live.current = { repo, target }
  })
  useEffect(() => {
    const { repo: r, target: t } = live.current
    const tok = `${reqKey}#${nonce}`
    // Hiding and showing the same review keeps its answer instead of reading again.
    if (!reqKey || !r || !t || fetched.current === tok) {
      return
    }
    let off = false
    const started = generation.current
    readHostedReviewProperties(r, t).then(
      (access) => {
        if (!off && generation.current === started) {
          fetched.current = tok
          setSt({ key: reqKey, access, error: false })
        }
      },
      (error: unknown) => {
        if (off || generation.current !== started) {
          return
        }
        fetched.current = tok
        const legacy = error instanceof HostedReviewUpdateRequiredError
        setSt({ key: reqKey, access: legacy ? 'legacy' : null, error: !legacy })
      }
    )
    return () => {
      off = true
    }
  }, [reqKey, nonce])
  const reload = useCallback(() => {
    generation.current += 1
    setSt((x) => ({ ...x, error: false }))
    setNonce((n) => n + 1)
  }, [])
  // A confirmed save folds into the accepted answer; the re-read that follows replaces it.
  const setLabels = useCallback((labels: HostedReviewLabel[]) => {
    generation.current += 1
    setSt((x) =>
      x.access && x.access !== 'legacy' ? { ...x, access: { ...x.access, labels } } : x
    )
  }, [])
  const sameReview = Boolean(reviewKey && st.key?.startsWith(`${reviewKey}:`))
  // A state change re-reads access; the previous answer stands until the new one lands.
  // Without an exact target there is nothing to ask, so the existing writes stay offered as before.
  const unresolved =
    Boolean(repo) && !reviewKey && repo?.kind !== 'folder' && isForge(review?.provider)
  return {
    access: unresolved ? 'legacy' : sameReview ? st.access : null,
    error: st.key === reqKey && st.error,
    loading: Boolean(reqKey) && (!sameReview || !st.access) && !(st.key === reqKey && st.error),
    reload,
    setLabels
  }
}
