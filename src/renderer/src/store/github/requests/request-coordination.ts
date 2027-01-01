import type { PRCheckContract } from '@/lib/source-control/checks/pr-check-observation-contract'
import type { PRCheckDetail } from '../../../../../shared/github/checks/check-types'
import type {
  GitHubReactionContent,
  PRComment
} from '../../../../../shared/github/comments/comment-types'
import type {
  GitHubPRRefreshReason,
  PRSnapshotReply
} from '../../../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import type {
  IssueInfo,
  PRInfo
} from '../../../../../shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { GetProjectViewTableResult } from '../../../../../shared/github/projects/project-result-types'
import type { LinkedReviewClearScope } from '../pull-requests/linked-review-clear'
import type { AppState } from '../../types'
import { matchesRepoCacheEviction, type RepoCacheEviction } from '../cache/cache-identity'
import type { PromiseSettlementWaiters } from '../../../../../shared/concurrency/promise-settlement-waiters'

export type InflightPR = {
  promise: Promise<PRInfo | null>
  controller: AbortController
  waiters: PromiseSettlementWaiters<PRInfo | null>
  force: boolean
  generation: number
  lookupHintKey: string
  reason?: GitHubPRRefreshReason
  /** A poll's flight, refused by an idle-stopped WSL host: a counted read must not join it. */
  background?: boolean
  superseded?: boolean
  outcome?: PRSnapshotReply
}
export type InflightChecks = {
  promise: Promise<PRCheckDetail[]>
  /** The provider reply alone, so a failed successor can land it without waiting on this request. */
  reply?: Promise<PRCheckDetail[]>
  requestId: number
  force: boolean
  noCache: boolean
  /** A user act's request may start a stopped WSL distro; a poll's would be refused. */
  wakeWslDistro?: boolean
}
export type PRCommentReactionChange = {
  reactionSubjectId: string
  content: GitHubReactionContent
  reacted: boolean
}
export type InflightComments = {
  promise: Promise<PRComment[] | null>
  reply?: Promise<PRComment[]>
  requestId: number
  postedComments: PRComment[]
  savedReactions: PRCommentReactionChange[]
  mutated?: boolean
}
export type InflightWorkItems = {
  promise: Promise<readonly GitHubWorkItem[] | undefined>
  controller: AbortController
  waiters: PromiseSettlementWaiters<readonly GitHubWorkItem[] | undefined>
  requestId: number
  force: boolean
  noCache: boolean
  requireComplete: boolean
  wakeWslDistro?: boolean
}
export type InflightProjectView = {
  promise: Promise<GetProjectViewTableResult>
  requestId: number
  force: boolean
}

export const inflightPRRequests = new Map<string, InflightPR>()
export const inflightIssueRequests = new Map<string, Promise<IssueInfo | null>>()
/** Cached issues written by a saved edit; a disk load or another read also replaces the object, but isn't newer. */
export const confirmedIssueEdits = new WeakSet<IssueInfo>()
export const inflightChecksRequests = new Map<string, InflightChecks>()
export const inflightCommentsRequests = new Map<string, InflightComments>()
export const pendingPRCommentReactions = new Set<PRCommentReactionChange & { cacheKey: string }>()
export const inflightWorkItemsRequests = new Map<string, InflightWorkItems>()
export const inflightProjectViewRequests = new Map<string, InflightProjectView>()
export const prRequestGenerations = new Map<string, number>()

const activeCommentsRequests = new Map<string, Set<InflightComments>>()

export function registerActiveCommentsRequest(cacheKey: string, entry: InflightComments): void {
  let bucket = activeCommentsRequests.get(cacheKey)
  if (!bucket) {
    bucket = new Set()
    activeCommentsRequests.set(cacheKey, bucket)
  }
  bucket.add(entry)
}

export function unregisterActiveCommentsRequest(cacheKey: string, entry: InflightComments): void {
  const bucket = activeCommentsRequests.get(cacheKey)
  if (!bucket) {
    return
  }
  bucket.delete(entry)
  if (bucket.size === 0) {
    activeCommentsRequests.delete(cacheKey)
  }
}

export function invalidateActiveCommentsRequests(cacheKey: string): void {
  const bucket = activeCommentsRequests.get(cacheKey)
  if (bucket) {
    for (const entry of bucket) {
      entry.mutated = true
    }
  }
  inflightCommentsRequests.delete(cacheKey)
}
export const prRefreshStartedHostedReviewEntries = new Map<
  string,
  {
    entry: AppState['hostedReviewCache'][string] | undefined
    checkContract?: PRCheckContract
    expiresAt: number
  }
>()
export const prRefreshStartedLinkedReviewScopes = new Map<
  string,
  { sequence: number; scope: LinkedReviewClearScope; expiresAt: number }
>()

let providerRequestSequence = 0

/** Stamp identifying one provider request, captured before it awaits so it can recheck ownership after. */
export function nextProviderRequestId(): number {
  providerRequestSequence += 1
  return providerRequestSequence
}

/** Bounded upgrade waits permit concurrent strengths; only current key owner may cache replies or late weaker results gain fresh timestamps over newer data. */
export function ownsInflightRequest<T extends { requestId: number }>(
  registry: ReadonlyMap<string, T>,
  key: string,
  requestId: number
): boolean {
  return registry.get(key)?.requestId === requestId
}

const PROVIDER_REQUEST_CONCURRENCY = 8
let providerRequestsInFlight = 0
const providerRequestWaiters: (() => void)[] = []

export async function acquireProviderRequestSlot(): Promise<void> {
  if (providerRequestsInFlight < PROVIDER_REQUEST_CONCURRENCY) {
    providerRequestsInFlight += 1
    return
  }
  await new Promise<void>((resolve) => providerRequestWaiters.push(resolve))
}

export function releaseProviderRequestSlot(): void {
  const next = providerRequestWaiters.shift()
  if (next) {
    next()
    return
  }
  providerRequestsInFlight -= 1
}

export function clearInflightWorkItemsForRepo(eviction: RepoCacheEviction): void {
  for (const key of Array.from(inflightWorkItemsRequests.keys())) {
    if (matchesRepoCacheEviction(key, eviction)) {
      inflightWorkItemsRequests.delete(key)
    }
  }
}

/** Every caller waits as a waiter, so the request is cancelled only when the last one leaves. */
export function waitForWorkItems(
  inflight: InflightWorkItems,
  signal: AbortSignal | undefined
): Promise<readonly GitHubWorkItem[] | undefined> {
  return inflight.waiters
    .wait({
      signal,
      onAbandon: () => {
        if (inflight.waiters.waiterCount === 0) {
          inflight.controller.abort()
        }
      }
    })
    .catch((error: unknown) => {
      if (signal?.aborted) {
        return undefined
      }
      throw error
    })
}
