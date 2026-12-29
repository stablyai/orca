import type {
  HostedMergeQueueEntry,
  HostedMergeQueueEntryState,
  HostedMergeQueueSnapshot
} from '../../../shared/source-control/merge-queue/hosted-merge-queue-types'
import type { DepartureClassification } from './merge-queue-departures'

export const GITHUB_DEFAULT_BRANCH_QUERY = `query($owner: String!, $repo: String!) {
  repository(owner: $owner, name: $repo) { defaultBranchRef { name } }
}`

export const GITHUB_MERGE_QUEUE_QUERY = `query($owner: String!, $repo: String!, $branch: String!) {
  viewer { login }
  repository(owner: $owner, name: $repo) {
    defaultBranchRef { name }
    mergeQueue(branch: $branch) {
      url
      entries(first: 100) {
        totalCount
        nodes {
          position
          state
          estimatedTimeToMerge
          enqueuedAt
          enqueuer { login }
          headCommit { oid statusCheckRollup { state } }
          pullRequest { number title url author { login } }
        }
      }
    }
  }
}`

type ParsedQueue = Omit<HostedMergeQueueSnapshot, 'departures' | 'readAt' | 'stale'>

const ENTRY_STATES: Record<string, HostedMergeQueueEntryState> = {
  QUEUED: 'waiting',
  AWAITING_CHECKS: 'running',
  MERGEABLE: 'mergeable',
  UNMERGEABLE: 'unmergeable',
  LOCKED: 'locked'
}

export function mapGitHubEntryState(state: unknown): HostedMergeQueueEntryState {
  return (typeof state === 'string' && ENTRY_STATES[state]) || 'waiting'
}

function mapRollup(state: unknown): HostedMergeQueueEntry['checks'] {
  switch (state) {
    case 'SUCCESS':
      return 'success'
    case 'FAILURE':
    case 'ERROR':
      return 'failure'
    case 'PENDING':
    case 'EXPECTED':
      return 'pending'
    default:
      return null
  }
}

function str(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function obj(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null
}

function login(value: unknown): string | null {
  return str(obj(value)?.login)
}

function parseEntry(node: unknown, viewer: string | null): HostedMergeQueueEntry | null {
  const n = obj(node)
  const pr = obj(n?.pullRequest)
  if (!n || !pr || typeof pr.number !== 'number' || typeof n.position !== 'number') {
    return null
  }
  const author = login(pr.author)
  const enqueuer = login(n.enqueuer)
  const me = viewer?.toLowerCase()
  const head = obj(n.headCommit)
  return {
    prNumber: pr.number,
    title: str(pr.title) ?? '',
    url: str(pr.url) ?? '',
    author,
    position: n.position,
    state: mapGitHubEntryState(n.state),
    etaSeconds: typeof n.estimatedTimeToMerge === 'number' ? n.estimatedTimeToMerge : null,
    enqueuedAt: str(n.enqueuedAt) ?? '',
    mine: Boolean(me) && (author?.toLowerCase() === me || enqueuer?.toLowerCase() === me),
    testCommitSha: str(head?.oid),
    checks: mapRollup(obj(head?.statusCheckRollup)?.state)
  }
}

export function parseGitHubMergeQueueResponse(
  stdout: string,
  branch: string
): { viewer: string | null; defaultBranch: string | null; queue: ParsedQueue | null } {
  const data = obj(obj(JSON.parse(stdout))?.data)
  const repository = obj(data?.repository)
  const viewer = login(data?.viewer)
  const defaultBranch = str(obj(repository?.defaultBranchRef)?.name)
  const mergeQueue = obj(repository?.mergeQueue)
  if (!mergeQueue) {
    return { viewer, defaultBranch, queue: null }
  }
  const entries = obj(mergeQueue.entries)
  const nodes = Array.isArray(entries?.nodes) ? entries.nodes : []
  const parsed = nodes
    .map((node) => parseEntry(node, viewer))
    .filter((entry): entry is HostedMergeQueueEntry => entry !== null)
    .sort((a, b) => a.position - b.position)
  return {
    viewer,
    defaultBranch,
    queue: {
      branch,
      queueUrl: str(mergeQueue.url),
      totalCount: typeof entries?.totalCount === 'number' ? entries.totalCount : parsed.length,
      entries: parsed
    }
  }
}

function isFromThisVisit(createdAt: string | null, enqueuedAt: string): boolean {
  const removedAt = createdAt ? Date.parse(createdAt) : Number.NaN
  const queuedAt = Date.parse(enqueuedAt)
  return Number.isNaN(queuedAt) || (!Number.isNaN(removedAt) && removedAt >= queuedAt)
}

/** Reads a batched `pr<N>: pullRequest(...)` query; anything unproven stays 'unknown'. */
export function parseDepartureClassifications(
  stdout: string,
  departed: Pick<HostedMergeQueueEntry, 'prNumber' | 'enqueuedAt'>[]
): DepartureClassification[] {
  const repository = obj(obj(obj(JSON.parse(stdout))?.data)?.repository)
  return departed.map(({ prNumber, enqueuedAt }): DepartureClassification => {
    const pr = obj(repository?.[`pr${prNumber}`])
    if (!pr) {
      return { prNumber, kind: 'unknown' }
    }
    if (pr.merged === true) {
      return { prNumber, kind: 'merged', reason: null }
    }
    const nodes = obj(pr.timelineItems)?.nodes
    const removal = Array.isArray(nodes) ? nodes.map(obj).find(Boolean) : null
    // Why: an event from an earlier queue visit says nothing about this exit; wait for proof.
    if (!removal || !isFromThisVisit(str(removal.createdAt), enqueuedAt)) {
      return { prNumber, kind: 'unknown' }
    }
    return { prNumber, kind: 'removed', reason: str(removal.reason) }
  })
}
