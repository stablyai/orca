import { useEffect, useState } from 'react'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import {
  hostedReviewBaseNeedsRemoteNames,
  normalizeHostedReviewBaseRef,
  normalizeHostedReviewHeadRef
} from '../../../../../../shared/source-control/hosted-review/hosted-review-refs'

export type HostedReviewStackParent = Pick<HostedReviewInfo, 'number' | 'url'>

type FetchHostedReviewForBranch = (
  repoPath: string,
  branch: string,
  options?: { repoId?: string; repoOwnerExecutionHostId?: string; active?: boolean }
) => Promise<HostedReviewInfo | null>

type UseHostedReviewStackParentOptions = {
  enabled: boolean
  repoPath: string
  repoId?: string | null
  repoOwnerExecutionHostId?: string | null
  base: string
  /** Only the repo default skips stack lookup; a child worktree’s own base remains a valid stack parent. */
  repoDefaultBase?: string | null
  head: string
  fetchHostedReviewForBranch: FetchHostedReviewForBranch
}

type SettledLookup = {
  key: string
  review: HostedReviewStackParent | null
}

const LOOKUP_DEBOUNCE_MS = 300

export function useHostedReviewStackParent({
  enabled,
  repoPath,
  repoId,
  repoOwnerExecutionHostId,
  base,
  repoDefaultBase,
  head,
  fetchHostedReviewForBranch
}: UseHostedReviewStackParentOptions): HostedReviewStackParent | null {
  const normalizedBase = normalizeHostedReviewBaseRef(base).trim()
  const normalizedDefault = normalizeHostedReviewBaseRef(repoDefaultBase ?? '').trim()
  const normalizedHead = normalizeHostedReviewHeadRef(head)
  const canLookup =
    enabled &&
    repoPath.length > 0 &&
    !hostedReviewBaseNeedsRemoteNames(base) &&
    normalizedBase.length > 0 &&
    normalizedBase !== normalizedDefault &&
    normalizedBase !== normalizedHead
  const lookupKey = canLookup
    ? `${repoOwnerExecutionHostId ?? ''}:${repoId ?? repoPath}:${normalizedBase}`
    : null
  const [settled, setSettled] = useState<SettledLookup | null>(null)

  useEffect(() => {
    if (!lookupKey) {
      return
    }
    let cancelled = false
    const timer = setTimeout(() => {
      void fetchHostedReviewForBranch(repoPath, normalizedBase, {
        ...(repoId ? { repoId } : {}),
        ...(repoOwnerExecutionHostId ? { repoOwnerExecutionHostId } : {}),
        active: true
      }).then(
        (review) => {
          if (cancelled) {
            return
          }
          const openGitHubReview =
            review?.provider === 'github' && (review.state === 'open' || review.state === 'draft')
              ? { number: review.number, url: review.url }
              : null
          setSettled({ key: lookupKey, review: openGitHubReview })
        },
        () => {
          if (!cancelled) {
            setSettled({ key: lookupKey, review: null })
          }
        }
      )
    }, LOOKUP_DEBOUNCE_MS)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [
    fetchHostedReviewForBranch,
    lookupKey,
    normalizedBase,
    repoId,
    repoOwnerExecutionHostId,
    repoPath
  ])

  return lookupKey && settled?.key === lookupKey ? settled.review : null
}
