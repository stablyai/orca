import { summarizeProviderChecks } from '../../shared/source-control/checks/provider-check-summary'
import type {
  CheckStatus,
  PRMergeableState,
  ProviderCheckSummary
} from '../../shared/github/pull-requests/pull-request-types'
import {
  bitbucketBuildWebUrl,
  type BitbucketBuild,
  type BitbucketBuilds
} from '../../shared/bitbucket/build-status'

export type RawBitbucketPullRequest = {
  id?: number
  title?: string
  state?: string | null
  draft?: boolean | null
  updated_on?: string | null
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
  bitbucketBuilds?: BitbucketBuilds
  updatedAt: string
  mergeable: PRMergeableState
  headSha?: string
}

export type RawBitbucketBuildStatus = {
  uuid?: string | null
  key?: string | null
  name?: string | null
  url?: string | null
  state?: string | null
}

export function mapBitbucketBuild(raw: RawBitbucketBuildStatus): BitbucketBuild {
  const state = raw.state?.trim().toUpperCase()
  const name = (raw.name?.trim() || raw.key?.trim() || 'Build').slice(0, 256)
  const url = bitbucketBuildWebUrl(raw.url)
  return {
    id: (raw.uuid?.trim() || raw.key?.trim())?.slice(0, 256) || `${name}:${url ?? ''}`,
    name,
    state:
      state === 'SUCCESSFUL' ||
      state === 'FAILED' ||
      state === 'ERROR' ||
      state === 'STOPPED' ||
      state === 'INPROGRESS' ||
      state === 'PENDING'
        ? state
        : 'UNKNOWN',
    url
  }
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
  checksSummary?: ProviderCheckSummary,
  bitbucketBuilds?: BitbucketBuilds
): BitbucketPullRequestInfo | null {
  if (typeof raw.id !== 'number' || !raw.title || !raw.links?.html?.href) {
    return null
  }
  const headSha = raw.source?.commit?.hash?.trim()
  const state = mapBitbucketPullRequestState(raw.state)
  return {
    number: raw.id,
    title: raw.title,
    state: state === 'open' && raw.draft ? 'draft' : state,
    url: raw.links.html.href,
    status,
    ...(checksSummary ? { checksSummary } : {}),
    ...(bitbucketBuilds ? { bitbucketBuilds } : {}),
    updatedAt: raw.updated_on ?? '',
    mergeable: 'UNKNOWN',
    ...(headSha ? { headSha } : {})
  }
}
