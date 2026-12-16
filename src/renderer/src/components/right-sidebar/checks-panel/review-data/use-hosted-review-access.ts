import { useCallback, useEffect, useRef, useState } from 'react'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { githubProjectHost } from '../../../../../../shared/github/projects/project-identity'
import type { GitHubRepositoryIdentity } from '../../../../../../shared/github/repositories/repository-identity'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type {
  HostedReviewPropertiesParams,
  HostedReviewPropertiesResult
} from '../../../../../../shared/rpc-contract/source-control/hosted-review-params'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import {
  HostedReviewUpdateRequiredError,
  readHostedReviewProperties
} from '@/runtime/source-control/reviews/hosted-review-properties-client'

export type HostedReviewAccess = HostedReviewPropertiesResult | 'legacy'

function accessTarget(
  review: Pick<HostedReviewInfo, 'provider' | 'number' | 'gitlabProject'> | null,
  prRepo: GitHubRepositoryIdentity | null | undefined
): HostedReviewPropertiesParams['target'] | null {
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
  review: Pick<HostedReviewInfo, 'provider' | 'number' | 'state' | 'gitlabProject'> | null,
  prRepo: GitHubRepositoryIdentity | null | undefined,
  visible: boolean
): { access: HostedReviewAccess | null; error: boolean; reload: () => void } {
  const target = accessTarget(review, prRepo)
  const reviewKey =
    repo && target && repo.kind !== 'folder'
      ? JSON.stringify([getRepoExecutionHostId(repo), repo.id, target])
      : null
  const reqKey = visible && reviewKey ? `${reviewKey}:${review?.state}` : null
  const [st, setSt] = useState<{
    key: string | null
    access: HostedReviewAccess | null
    error: boolean
  }>({ key: null, access: null, error: false })
  const [nonce, setNonce] = useState(0)
  const live = useRef({ repo, target })
  useEffect(() => {
    live.current = { repo, target }
  })
  useEffect(() => {
    const { repo: r, target: t } = live.current
    if (!reqKey || !r || !t) {
      return
    }
    let off = false
    readHostedReviewProperties(r, t).then(
      (access) => !off && setSt({ key: reqKey, access, error: false }),
      (error: unknown) => {
        if (off) {
          return
        }
        const legacy = error instanceof HostedReviewUpdateRequiredError
        setSt({ key: reqKey, access: legacy ? 'legacy' : null, error: !legacy })
      }
    )
    return () => {
      off = true
    }
  }, [reqKey, nonce])
  const reload = useCallback(() => setNonce((n) => n + 1), [])
  const sameReview = Boolean(reviewKey && st.key?.startsWith(`${reviewKey}:`))
  // A state change re-reads access; the previous answer stands until the new one lands.
  return {
    access: sameReview ? st.access : null,
    error: st.key === reqKey && st.error,
    reload
  }
}
