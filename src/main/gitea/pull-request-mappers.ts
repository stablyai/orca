import type {
  CheckStatus,
  PRMergeableState
} from '../../shared/github/pull-requests/pull-request-types'

export type RawGiteaPullRequest = {
  number?: number
  title?: string
  state?: string | null
  html_url?: string | null
  updated_at?: string | null
  merged?: boolean | null
  draft?: boolean | null
  mergeable?: boolean | null
  head?: {
    ref?: string | null
    label?: string | null
    sha?: string | null
    repo?: { full_name?: string | null } | null
  } | null
  base?: {
    ref?: string | null
    repo?: { full_name?: string | null; default_branch?: string | null } | null
  } | null
}

export type GiteaPullRequestInfo = {
  number: number
  title: string
  state: 'open' | 'closed' | 'merged' | 'draft'
  url: string
  status: CheckStatus
  updatedAt: string
  mergeable: PRMergeableState
  headSha?: string
}

export type RawGiteaCombinedStatus = {
  state?: string | null
  statuses?: RawGiteaCommitStatus[] | null
}

export type RawGiteaCommitStatus = {
  status?: string | null
  state?: string | null
}

function classifyGiteaStatus(status: string | null | undefined): CheckStatus {
  switch (status?.trim().toLowerCase()) {
    case 'success':
      return 'success'
    case 'failure':
    case 'error':
    case 'warning':
      return 'failure'
    case 'pending':
      return 'pending'
    case 'skipped':
    case undefined:
    default:
      return 'neutral'
  }
}

export function deriveGiteaCommitStatus(rollup: RawGiteaCombinedStatus | null): CheckStatus {
  if (!rollup) {
    return 'neutral'
  }
  const statuses = rollup.statuses ?? []
  // Gitea 1.26+ reports state "pending" for a commit with no statuses at all.
  if (statuses.length === 0) {
    return 'neutral'
  }
  const combined = classifyGiteaStatus(rollup.state)
  if (combined !== 'neutral') {
    return combined
  }

  let hasPending = false
  for (const status of statuses) {
    const classified = classifyGiteaStatus(status.status ?? status.state)
    if (classified === 'failure') {
      return 'failure'
    }
    if (classified === 'pending') {
      hasPending = true
    }
  }
  if (hasPending) {
    return 'pending'
  }
  return statuses.every(
    (status) => classifyGiteaStatus(status.status ?? status.state) === 'success'
  )
    ? 'success'
    : 'neutral'
}

export function mapGiteaPullRequestState(
  raw: Pick<RawGiteaPullRequest, 'draft' | 'merged' | 'state'>
): GiteaPullRequestInfo['state'] {
  if (raw.merged) {
    return 'merged'
  }
  // Closed PRs can retain their draft flag; terminal state takes precedence.
  if (raw.state?.trim().toLowerCase() === 'closed') {
    return 'closed'
  }
  if (raw.draft) {
    return 'draft'
  }
  return 'open'
}

export function mapGiteaMergeable(
  raw: Pick<RawGiteaPullRequest, 'draft' | 'mergeable'>
): PRMergeableState {
  if (raw.mergeable === true) {
    return 'MERGEABLE'
  }
  // Gitea reports every work-in-progress PR as unmergeable, so false only signals a conflict on non-drafts.
  if (raw.mergeable === false && !raw.draft) {
    return 'CONFLICTING'
  }
  return 'UNKNOWN'
}

export function mapGiteaPullRequest(
  raw: RawGiteaPullRequest,
  status: CheckStatus
): GiteaPullRequestInfo | null {
  if (typeof raw.number !== 'number' || !raw.title || !raw.html_url) {
    return null
  }
  const headSha = raw.head?.sha?.trim()
  return {
    number: raw.number,
    title: raw.title,
    state: mapGiteaPullRequestState(raw),
    url: raw.html_url,
    status,
    updatedAt: raw.updated_at ?? '',
    mergeable: mapGiteaMergeable(raw),
    ...(headSha ? { headSha } : {})
  }
}
