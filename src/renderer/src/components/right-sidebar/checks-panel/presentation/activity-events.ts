import { summarizeProviderChecks } from '#shared/source-control/checks/provider-check-summary'
import type { PRCheckDetail } from '#shared/github/checks/check-types'
import type { HostedReviewReviewer } from '#shared/rpc-contract/source-control/hosted-review-params'
import type { HostedReviewInfo } from '#shared/source-control/hosted-review/hosted-review-contracts'

export type ActivityEvent = {
  key: string
  kind: 'merged' | 'failed' | 'running' | 'approved' | 'changesRequested' | 'opened'
  /** The person, check or branch the line names. */
  name?: string
  count?: number
  at?: string
}

export type ActivityEventSource = {
  review: Pick<HostedReviewInfo, 'provider' | 'state' | 'baseRefName'>
  checks: readonly PRCheckDetail[]
  /** GitLab's pipeline, which can fail while its listed jobs pass. */
  pipelineCheck: PRCheckDetail | null
  reviewers: readonly HostedReviewReviewer[]
  /** Null until the review's details are read. */
  author: string | null
  openedAt?: string
}

const isFailed = (check: PRCheckDetail): boolean => {
  const { failed, cancelled = 0 } = summarizeProviderChecks([check])
  return failed > cancelled
}
// A check waiting for approval is not running.
const isRunning = (check: PRCheckDetail): boolean => {
  const { pending, actionRequired = 0 } = summarizeProviderChecks([check])
  return pending > actionRequired
}

function checksEvent({
  checks,
  pipelineCheck
}: Pick<ActivityEventSource, 'checks' | 'pipelineCheck'>): ActivityEvent[] {
  const matching = (test: (check: PRCheckDetail) => boolean): PRCheckDetail[] => {
    const found = checks.filter(test)
    return found.length === 0 && pipelineCheck && test(pipelineCheck) ? [pipelineCheck] : found
  }
  const failed = matching(isFailed)
  if (failed.length > 0) {
    const at = failed.flatMap((check) => check.completedAt ?? []).sort()
    const name = failed.length === 1 ? failed[0].name : undefined
    return [{ key: 'checks', kind: 'failed', count: failed.length, name, at: at.at(-1) }]
  }
  const running = matching(isRunning)
  const at = running.flatMap((check) => check.startedAt ?? []).sort()
  return running.length > 0
    ? [{ key: 'checks', kind: 'running', count: running.length, at: at[0] }]
    : []
}

/** The feed's one-line events, by where they sit: above, among and below the comments. */
export function getActivityEvents({
  review,
  reviewers,
  author,
  openedAt,
  ...checks
}: ActivityEventSource): Record<'status' | 'reviews' | 'opened', ActivityEvent[]> {
  return {
    status: [
      ...(review.state === 'merged'
        ? [{ key: 'merged', kind: 'merged', name: review.baseRefName } as const]
        : []),
      ...checksEvent(checks)
    ],
    reviews: reviewers.flatMap((reviewer): ActivityEvent[] => {
      // As in the Reviewers row, asking again on GitHub replaces the last answer.
      const askedAgain = review.provider === 'github' && reviewer.requested
      if (reviewer.kind === 'team' || askedAgain) {
        return []
      }
      const { login: name, state } = reviewer
      const key = `review:${name}`
      return state === 'APPROVED'
        ? [{ key, kind: 'approved', name }]
        : state === 'CHANGES_REQUESTED'
          ? [{ key, kind: 'changesRequested', name }]
          : []
    }),
    opened: author ? [{ key: 'opened', kind: 'opened', name: author, at: openedAt }] : []
  }
}
