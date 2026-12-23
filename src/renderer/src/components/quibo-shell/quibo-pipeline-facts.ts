import type { QuiboCloudSession } from '../../../../shared/quibo/cloud-session'
import type {
  QuiboEngineTicket,
  QuiboTicketFacts
} from '../../../../shared/quibo/control-room-types'
import type { HostedReviewInfo } from '../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { PipelinePullRequestFacts } from './quibo-pipeline-plugin'
import type { QuiboSourcedTicket } from './quibo-work-items'

/** The parts of a hosted review this view shows; a linked review may have only its number yet. */
export type QuiboPipelineReview = Pick<HostedReviewInfo, 'number'> &
  Partial<Pick<HostedReviewInfo, 'provider' | 'url' | 'state' | 'status' | 'reviewDecision'>>

export type QuiboPipelineGaps = {
  agent: 'none' | null
  pr: 'none' | null
  ci: 'no-pr' | 'no-checks' | 'skipped' | null
  review: 'no-pr' | 'none' | 'no-decision' | null
}

const CI = { success: 'passing', failure: 'failing', pending: 'pending', neutral: null } as const
const REVIEW = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes',
  REVIEW_REQUIRED: 'pending'
} as const
export const CLOUD_PR_STATE = {
  draft: 'draft',
  open: 'open',
  merged: 'merged',
  closed: 'closed',
  branch: null,
  unknown: null
} as const

export function reviewFacts(review: QuiboPipelineReview): PipelinePullRequestFacts {
  return {
    prs: [{ number: review.number, url: review.url }],
    ci: review.status ? CI[review.status] : null,
    review: review.reviewDecision ? REVIEW[review.reviewDecision] : null,
    merged: review.state === 'merged'
  }
}

type Decision = NonNullable<QuiboEngineTicket['pullRequest']>['review']

const shownReview = (decision: Decision | undefined): PipelinePullRequestFacts['review'] =>
  decision === 'none' ? null : (decision ?? null)

/** What the engine recorded about the ticket's pull request; null when it knows of none. */
export function engineFacts(
  facts: QuiboTicketFacts,
  decision: Decision | undefined
): PipelinePullRequestFacts | null {
  return facts.prNumber === null
    ? null
    : {
        prs: [{ number: facts.prNumber, url: facts.prUrl ?? undefined }],
        ci: facts.ciState,
        review: shownReview(decision),
        merged: facts.prState === 'merged'
      }
}

export function cloudFacts(session: QuiboCloudSession): PipelinePullRequestFacts | null {
  return session.prNumber === null
    ? null
    : {
        prs: [{ number: session.prNumber, repo: session.repo ?? undefined }],
        ci: session.pullRequest?.ci ?? null,
        review: shownReview(session.pullRequest?.review),
        merged: session.status === 'merged'
      }
}

/** Tells "there is none" from "not known" for what the row's cells leave empty. */
export function pipelineGaps(
  ticket: QuiboSourcedTicket,
  known: { workspace: boolean; cloudSession: QuiboCloudSession | null },
  /** What its reader says of the shown pull request; used only where it gives no result. */
  pr: { review?: Decision; checks?: number | null; rounds?: number | null } | null
): QuiboPipelineGaps {
  const { workspace, cloudSession } = known
  const neverRan = ticket.lastRun === null && !workspace && !cloudSession
  if (!pr) {
    const looked = Boolean(ticket.facts?.checkedAt) && ticket.facts?.prNumber === null
    // GitHub shows only the branch of such a session; the other states it could not confirm.
    const cloudHasNone = !cloudSession || cloudSession.status === 'branch'
    const none =
      cloudHasNone && (looked || neverRan || (Boolean(cloudSession) && !workspace && !ticket.facts))
    return {
      agent: neverRan ? 'none' : null,
      pr: none ? 'none' : null,
      ci: none ? 'no-pr' : null,
      review: none ? 'no-pr' : null
    }
  }
  return {
    agent: neverRan ? 'none' : null,
    pr: null,
    ci: pr.checks === 0 ? 'no-checks' : pr.checks ? 'skipped' : null,
    review:
      pr.rounds === 0
        ? 'none'
        : pr.review === null || pr.review === undefined
          ? null
          : 'no-decision'
  }
}
