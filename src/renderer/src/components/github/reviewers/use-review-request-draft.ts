import { useMemo, useState } from 'react'
import type { GitHubAssignableUser } from '../../../../../shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'

/** The item's requested reviewers with unconfirmed local edits on top. */
export function useReviewRequestDraft(item: GitHubWorkItem) {
  const [localReviewRequests, setLocalReviewRequests] = useState<GitHubAssignableUser[]>(
    () => item.reviewRequests ?? []
  )
  const [source, setSource] = useState(() => ({
    itemId: item.id,
    repoId: item.repoId,
    reviewRequests: item.reviewRequests
  }))

  // Why: clear stale local edits before paint on item switch/refetch; a passive Effect leaves one stale render.
  if (
    source.itemId !== item.id ||
    source.repoId !== item.repoId ||
    source.reviewRequests !== item.reviewRequests
  ) {
    setSource({ itemId: item.id, repoId: item.repoId, reviewRequests: item.reviewRequests })
    setLocalReviewRequests(item.reviewRequests ?? [])
  }

  const reviewerSeedUsers = useMemo<GitHubAssignableUser[]>(() => {
    const byLogin = new Map<string, GitHubAssignableUser>()
    const add = (user: GitHubAssignableUser): void => {
      if (user.login) {
        byLogin.set(user.login.toLowerCase(), user)
      }
    }
    for (const user of localReviewRequests) {
      add(user)
    }
    for (const review of item.latestReviews ?? []) {
      add({ login: review.login, name: null, avatarUrl: review.avatarUrl ?? '' })
    }
    if (item.author) {
      add({ login: item.author, name: null, avatarUrl: '' })
    }
    return Array.from(byLogin.values())
  }, [item.author, item.latestReviews, localReviewRequests])

  const selectedReviewerLogins = useMemo(
    () =>
      new Set(
        localReviewRequests.map((reviewer) => reviewer.login.trim().toLowerCase()).filter(Boolean)
      ),
    [localReviewRequests]
  )

  const hasReviewerMetadata =
    item.reviewDecision !== undefined ||
    localReviewRequests.length > 0 ||
    item.reviewRequests !== undefined ||
    item.latestReviews !== undefined

  return {
    localReviewRequests,
    setLocalReviewRequests,
    reviewerSeedUsers,
    selectedReviewerLogins,
    hasReviewerMetadata
  }
}
