import type { PullRequestReview, ReviewDecision } from '../contracts'
import { cleanReport } from '../dispatcher/stop-report'
import { QUOTED_CHARS } from './pull-request-preview'

type Review = {
  id: string
  state: string
  body?: string | null
  submittedAt?: string | null
  author?: { login: string } | null
  commit?: { oid: string } | null
}
type Viewed = {
  reviews: readonly Review[]
  author?: { login: string } | null
  reviewDecision?: string | null
}

/** A later comment does not take a request for changes back; only an approval or a dismissal does. */
export function latestDecisions({ reviews, author }: Viewed): readonly Review[] {
  const latest = new Map<string, Review>()
  for (const review of [...reviews].sort((a, b) =>
    (a.submittedAt ?? '').localeCompare(b.submittedAt ?? '')
  )) {
    const reviewer = review.author?.login
    const decides = review.state !== 'PENDING' && review.state !== 'COMMENTED'
    if (decides && (!reviewer || reviewer !== author?.login)) {
      latest.set(reviewer || review.id, review)
    }
  }
  return [...latest.values()]
}

export const requestedChanges = (decided: readonly Review[]): PullRequestReview['changes'] =>
  decided
    .filter(({ state }) => state === 'CHANGES_REQUESTED')
    .map((review) => ({
      id: review.id,
      author: review.author?.login ?? '',
      body: cleanReport(review.body ?? '', QUOTED_CHARS)
    }))

const DECISIONS: Record<string, ReviewDecision> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes',
  REVIEW_REQUIRED: 'pending'
}

/** GitHub decides only where a branch rule asks for reviews; elsewhere the reviews themselves do. */
export function reviewDecision(view: Viewed, decided: readonly Review[]): ReviewDecision {
  const given = (state: string) => decided.some((review) => review.state === state)
  return (
    DECISIONS[view.reviewDecision ?? ''] ??
    (given('CHANGES_REQUESTED') ? 'changes' : given('APPROVED') ? 'approved' : 'none')
  )
}

export const reviewersOf = (reviews: readonly Review[], head?: string | null): string[] => [
  ...new Set(
    reviews
      .filter(({ state, commit }) => head && commit?.oid === head && state !== 'DISMISSED')
      .flatMap(({ author }) => author?.login ?? [])
  )
]
