import { summarizeProviderChecks } from '../../shared/source-control/checks/provider-check-summary'
import type { HostedReviewerVote } from '../../shared/source-control/hosted-review/hosted-review-contracts'
import type {
  CheckStatus,
  PRMergeableState,
  ProviderCheckSummary
} from '../../shared/github/pull-requests/pull-request-types'

export type RawBitbucketPullRequest = {
  id?: number
  title?: string
  state?: string | null
  draft?: boolean | null
  updated_on?: string | null
  participants?:
    | {
        role?: string | null
        approved?: boolean | null
        state?: string | null
        user?: {
          display_name?: string | null
          nickname?: string | null
          uuid?: string | null
          account_id?: string | null
          username?: string | null
        } | null
      }[]
    | null
  links?: {
    html?: {
      href?: string
    }
  }
  source?: {
    branch?: {
      name?: string
    }
    commit?: {
      hash?: string
    } | null
    repository?: { full_name?: string | null } | null
  }
  destination?: {
    branch?: {
      name?: string
    }
    repository?: { full_name?: string | null } | null
  }
}

export type BitbucketPullRequestInfo = {
  number: number
  title: string
  state: 'open' | 'draft' | 'closed' | 'merged'
  url: string
  status: CheckStatus
  checksSummary?: ProviderCheckSummary
  updatedAt: string
  mergeable: PRMergeableState
  headSha?: string
  baseRefName?: string
  reviewerVotes?: HostedReviewerVote[]
}

export type RawBitbucketBuildStatus = {
  state?: string | null
}

export function mapBitbucketPullRequestState(
  state: string | null | undefined
): BitbucketPullRequestInfo['state'] {
  switch (state?.trim().toUpperCase()) {
    case 'MERGED':
      return 'merged'
    case 'DECLINED':
    case 'SUPERSEDED':
      return 'closed'
    case 'OPEN':
    case undefined:
    default:
      return 'open'
  }
}

export function deriveBitbucketBuildStatus(
  statuses: readonly RawBitbucketBuildStatus[]
): CheckStatus {
  if (statuses.length === 0) {
    return 'neutral'
  }
  const states = statuses.map((status) => status.state?.trim().toUpperCase() ?? '')
  if (states.some((state) => state === 'FAILED' || state === 'STOPPED' || state === 'ERROR')) {
    return 'failure'
  }
  if (states.some((state) => state === 'INPROGRESS' || state === 'PENDING')) {
    return 'pending'
  }
  if (states.every((state) => state === 'SUCCESSFUL')) {
    return 'success'
  }
  return 'neutral'
}

export function summarizeBitbucketBuildStatuses(
  statuses: readonly RawBitbucketBuildStatus[]
): ProviderCheckSummary {
  const summary = summarizeProviderChecks(
    statuses.map(({ state }) => ({
      status: 'completed',
      conclusion:
        {
          SUCCESSFUL: 'success',
          FAILED: 'failure',
          ERROR: 'failure',
          STOPPED: 'cancelled',
          INPROGRESS: 'pending',
          PENDING: 'pending'
        }[state?.trim().toUpperCase() ?? ''] ?? 'neutral'
    }))
  )
  return { ...summary, state: statuses.length ? deriveBitbucketBuildStatus(statuses) : 'none' }
}

export function mapBitbucketPullRequest(
  raw: RawBitbucketPullRequest,
  status: CheckStatus,
  checksSummary?: ProviderCheckSummary
): BitbucketPullRequestInfo | null {
  if (typeof raw.id !== 'number' || !raw.title || !raw.links?.html?.href) {
    return null
  }
  const headSha = raw.source?.commit?.hash?.trim()
  const baseRefName = raw.destination?.branch?.name?.trim()
  const reviewerVotes = raw.participants
    ?.filter(
      (participant) =>
        participant.role === 'REVIEWER' ||
        participant.approved === true ||
        participant.state === 'approved' ||
        participant.state === 'changes_requested'
    )
    .map((participant): HostedReviewerVote => ({
      id:
        participant.user?.uuid?.trim() ||
        (participant.user?.account_id?.trim()
          ? `account:${participant.user.account_id.trim()}`
          : participant.user?.username?.trim()
            ? `username:${participant.user.username.trim()}`
            : participant.user?.nickname?.trim()
              ? `nickname:${participant.user.nickname.trim()}`
              : undefined),
      name:
        participant.user?.display_name?.trim() ||
        participant.user?.nickname?.trim() ||
        participant.user?.uuid ||
        'Reviewer',
      decision:
        participant.state === 'changes_requested'
          ? 'changes_requested'
          : participant.state === 'approved' || participant.approved === true
            ? 'approved'
            : participant.state != null
              ? 'unknown'
              : participant.approved === false
                ? 'pending'
                : 'unknown'
    }))
  const state = mapBitbucketPullRequestState(raw.state)
  return {
    number: raw.id,
    title: raw.title,
    state: state === 'open' && raw.draft ? 'draft' : state,
    url: raw.links.html.href,
    status,
    ...(checksSummary ? { checksSummary } : {}),
    updatedAt: raw.updated_on ?? '',
    mergeable: 'UNKNOWN',
    ...(baseRefName ? { baseRefName } : {}),
    ...(reviewerVotes ? { reviewerVotes } : {}),
    ...(headSha ? { headSha } : {})
  }
}
