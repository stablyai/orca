import { summarizeProviderChecks } from '../../shared/source-control/checks/provider-check-summary'
import type {
  CheckStatus,
  PRMergeableState,
  ProviderCheckSummary
} from '../../shared/github/pull-requests/pull-request-types'

export type RawAzureDevOpsStatus = {
  id?: number
  state?: string | null
  context?: { genre?: string | null; name?: string | null } | null
}

export type RawAzureDevOpsPullRequest = {
  pullRequestId?: number
  codeReviewId?: number
  title?: string | null
  status?: string | null
  isDraft?: boolean | null
  creationDate?: string | null
  closedDate?: string | null
  mergeStatus?: string | null
  sourceRefName?: string | null
  targetRefName?: string | null
  forkSource?: { repository?: { id?: string | null } | null } | null
  lastMergeSourceCommit?: {
    commitId?: string | null
  } | null
  statuses?: RawAzureDevOpsStatus[] | null
  _links?: {
    web?: {
      href?: string | null
    } | null
  } | null
}

export type AzureDevOpsPullRequestInfo = {
  number: number
  title: string
  state: 'open' | 'closed' | 'merged' | 'draft'
  url: string
  status: CheckStatus
  checksSummary?: ProviderCheckSummary
  updatedAt: string
  mergeable: PRMergeableState
  headSha?: string
}

export function mapAzureDevOpsPullRequestState(
  raw: Pick<RawAzureDevOpsPullRequest, 'isDraft' | 'status'>
): AzureDevOpsPullRequestInfo['state'] {
  const status = raw.status?.trim().toLowerCase()
  if (status === 'completed') {
    return 'merged'
  }
  if (status === 'abandoned') {
    return 'closed'
  }
  if (raw.isDraft) {
    return 'draft'
  }
  return 'open'
}

export function mapAzureDevOpsMergeable(mergeStatus: string | null | undefined): PRMergeableState {
  switch (mergeStatus?.trim().toLowerCase()) {
    case 'succeeded':
      return 'MERGEABLE'
    case 'conflicts':
      return 'CONFLICTING'
    case undefined:
    default:
      return 'UNKNOWN'
  }
}

function classifyAzureDevOpsStatus(state: string | null | undefined): CheckStatus {
  switch (state?.trim().toLowerCase()) {
    case 'succeeded':
    case 'success':
      return 'success'
    case 'failed':
    case 'error':
    case 'rejected':
    case 'canceled':
    case 'cancelled':
      return 'failure'
    case 'pending':
    case 'inprogress':
    case 'in_progress':
    case 'queued':
    case 'running':
      return 'pending'
    case undefined:
    default:
      return 'neutral'
  }
}

/** Azure DevOps keeps each posted PR status; only the newest one per context is current. */
export function latestAzureDevOpsStatuses(
  statuses: readonly RawAzureDevOpsStatus[]
): RawAzureDevOpsStatus[] {
  const latest = new Map<string | RawAzureDevOpsStatus, RawAzureDevOpsStatus>()
  for (const status of statuses) {
    const { genre, name } = status.context ?? {}
    const key = name ? JSON.stringify([genre ?? '', name]) : status
    const known = latest.get(key)
    if (!known || (status.id ?? 0) >= (known.id ?? 0)) {
      latest.set(key, status)
    }
  }
  return [...latest.values()]
}

export function deriveAzureDevOpsStatus(statuses: readonly RawAzureDevOpsStatus[]): CheckStatus {
  if (statuses.length === 0) {
    return 'neutral'
  }
  const classified = statuses.map((status) => classifyAzureDevOpsStatus(status.state))
  if (classified.includes('failure')) {
    return 'failure'
  }
  if (classified.includes('pending')) {
    return 'pending'
  }
  if (classified.every((status) => status === 'success')) {
    return 'success'
  }
  return 'neutral'
}

export function summarizeAzureDevOpsStatuses(
  statuses: readonly RawAzureDevOpsStatus[]
): ProviderCheckSummary {
  const summary = summarizeProviderChecks(
    statuses.map(({ state }) => ({
      status: 'completed',
      conclusion: ['canceled', 'cancelled'].includes(state?.trim().toLowerCase() ?? '')
        ? 'cancelled'
        : { success: 'success', failure: 'failure', pending: 'pending', neutral: 'neutral' }[
            classifyAzureDevOpsStatus(state)
          ]
    }))
  )
  return { ...summary, state: statuses.length ? deriveAzureDevOpsStatus(statuses) : 'none' }
}

export function mapAzureDevOpsPullRequest(
  raw: RawAzureDevOpsPullRequest,
  status: CheckStatus,
  webBaseUrl: string,
  checksSummary?: ProviderCheckSummary
): AzureDevOpsPullRequestInfo | null {
  if (typeof raw.pullRequestId !== 'number' || !raw.title) {
    return null
  }
  const headSha = raw.lastMergeSourceCommit?.commitId?.trim()
  return {
    number: raw.pullRequestId,
    title: raw.title,
    state: mapAzureDevOpsPullRequestState(raw),
    url:
      raw._links?.web?.href ?? `${webBaseUrl.replace(/\/+$/, '')}/pullrequest/${raw.pullRequestId}`,
    status,
    ...(checksSummary ? { checksSummary } : {}),
    updatedAt: raw.closedDate ?? raw.creationDate ?? '',
    mergeable: mapAzureDevOpsMergeable(raw.mergeStatus),
    ...(headSha ? { headSha } : {})
  }
}
