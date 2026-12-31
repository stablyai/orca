import type { PRComment } from '#shared/github/comments/comment-types'
import type { PRCheckDetail } from '#shared/github/checks/check-types'
import type {
  GitHubAssignableUser,
  GitHubPRFileViewedState
} from '#shared/github/pull-requests/pull-request-types'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '#shared/github/repositories/repository-identity'
import { githubRepoIdentityKey } from '#shared/github/repositories/repository-identity-key'
import type {
  GitHubWorkItem,
  GitHubWorkItemDetails
} from '#shared/github/work-items/work-item-types'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import type { GitHubDescriptionSaved } from '#shared/work-items/issue-mutation-types'
import { onGitHubWorkItemDetailsCacheMutation } from '@/lib/work-items/github/github-work-item-details-cache-events'
import { createListenerSet } from '#shared/collections/listener-set'
import { projectPRCheckOwner } from '#shared/github/checks/complete-pr-check-owner'
import { omitUndefinedValues } from '#shared/rpc-contract/client-ui/ui-update-value-tolerance-params'
import { summarizeProviderChecks } from '#shared/source-control/checks/provider-check-summary'

// Bound cached details for instant reopen; refresh stale entries on open.
export const WORK_ITEM_DETAILS_CACHE_MAX = 50
export const WORK_ITEM_DETAILS_FRESH_MS = 30_000
export const WORK_ITEM_DETAILS_UNAVAILABLE_MESSAGE = 'Unable to load details for this GitHub item.'
type OwnPRChange = Pick<GitHubWorkItem, 'state' | 'updatedAt'> & { before?: OwnPRChange }
export type WorkItemDetailsCacheEntry = {
  details: GitHubWorkItemDetails | null
  /** 0 when the next open must read again, e.g. after a failed read or a posted comment. */
  fetchedAt: number
  pending?: Promise<GitHubWorkItemDetails | null> & { isCurrent?: () => boolean }
  error?: string
  errorCode?: 'unavailable'
  // Why: invalidation keeps the shown details but owes one fresh read; the read's start clears it.
  rereadOwed?: true
  /** Failed reads since the last accepted one; only an accepted read clears it. */
  failedReads?: number
  /** The state the user set since the last accepted read; stands in for the details' while reads fail. */
  ownChange?: OwnPRChange
  viewed?: { requests: Map<string, object>; paths: ReadonlySet<string> }
}
export const optimisticWorkItemComments = new Map<string, PRComment[]>()
export const workItemDetailsCache = new Map<string, WorkItemDetailsCacheEntry>()

export function withWorkItemDetailsItem(
  details: GitHubWorkItemDetails,
  item: GitHubWorkItem
): GitHubWorkItemDetails {
  return {
    ...details,
    item,
    ...(item.assignees === undefined ? {} : { assignees: item.assignees.map((user) => user.login) })
  }
}

// Replace entry identity on every write so useSyncExternalStore snapshots stay stable between notifications.
const workItemDetailsCacheListeners = createListenerSet()
export const subscribeWorkItemDetailsCache = workItemDetailsCacheListeners.subscribe

export function getWorkItemDetailsCacheKey(args: {
  repoPath: string
  repoId: string
  issueSourcePreference: string | undefined
  sourceCacheScope?: string | null
  sourceContext?: TaskSourceContext | null
  type: 'issue' | 'pr'
  number: number
  ownerRepo?: GitHubOwnerRepo | null
  bindingKey?: string
}): string {
  // NUL-separate routing axes to prevent key collisions; keep repoPath second for path-only invalidation events.
  const sourceKey = args.ownerRepo
    ? githubRepoIdentityKey(args.ownerRepo)
    : (args.issueSourcePreference ?? 'auto')
  const keyParts = args.sourceCacheScope
    ? [args.repoId, args.repoPath, args.sourceCacheScope, sourceKey, args.type]
    : [args.repoId, args.repoPath, sourceKey, args.type]
  keyParts.splice(2, 0, ...(args.bindingKey ? [args.bindingKey] : []))
  return [...keyParts, args.number].join('\0')
}

export function touchWorkItemDetailsCache(key: string, entry: WorkItemDetailsCacheEntry): void {
  // Reinsert as most recent; Map order supplies the eviction order.
  const previous = workItemDetailsCache.get(key)
  workItemDetailsCache.delete(key)
  workItemDetailsCache.set(key, { ...entry, viewed: entry.viewed ?? previous?.viewed })
  while (workItemDetailsCache.size > WORK_ITEM_DETAILS_CACHE_MAX) {
    const oldest = workItemDetailsCache.keys().next().value
    if (oldest === undefined) {
      break
    }
    workItemDetailsCache.delete(oldest)
    optimisticWorkItemComments.delete(oldest)
  }
  workItemDetailsCacheListeners.notify()
}

export function invalidateWorkItemDetailsCacheForKey(key: string): void {
  const existed = markWorkItemDetailsRereadOwed(key)
  if (existed) {
    workItemDetailsCacheListeners.notify()
  }
}

// Dropping `pending` is the fence: a settle applies only while the entry still holds its own request.
// Retire the pending read and owe one replacement read, keeping loaded details; an entry without details goes cold.
function markWorkItemDetailsRereadOwed(key: string): boolean {
  const prev = workItemDetailsCache.get(key)
  if (!prev) {
    return false
  }
  if (prev.details) {
    workItemDetailsCache.set(key, {
      details: prev.details,
      fetchedAt: prev.fetchedAt,
      rereadOwed: true,
      failedReads: prev.failedReads,
      ownChange: prev.ownChange,
      viewed: prev.viewed
    })
  } else {
    workItemDetailsCache.delete(key)
  }
  return true
}

// Without an exact key, invalidate matching repo/type/number entries across source preferences.
export function invalidateWorkItemDetailsCacheByMatch(args: {
  repoPath: string
  repoId?: string
  type: 'issue' | 'pr'
  number: number
}): void {
  if (!args.repoId && !args.repoPath) {
    // Why: an empty path would otherwise match every runtime-only entry of that type/number across repos.
    return
  }
  const suffix = `\0${args.type}\0${args.number}`
  let removed = false
  for (const key of Array.from(workItemDetailsCache.keys())) {
    if (!key.endsWith(suffix)) {
      continue
    }
    // Prefer repoId when supplied; path-only events match the key’s repository path.
    const [keyRepoId, keyRepoPath] = key.split('\0')
    const matches = args.repoId ? keyRepoId === args.repoId : keyRepoPath === args.repoPath
    if (matches) {
      markWorkItemDetailsRereadOwed(key)
      removed = true
    }
  }
  if (removed) {
    workItemDetailsCacheListeners.notify()
  }
}

export function patchCachedPRFileViewedState(
  cacheKey: string,
  path: string,
  viewerViewedState: GitHubPRFileViewedState
): GitHubPRFileViewedState | undefined {
  const prev = workItemDetailsCache.get(cacheKey)
  const files = prev?.details?.files
  if (!prev?.details || !files) {
    return undefined
  }
  let previousState: GitHubPRFileViewedState | undefined
  const nextFiles = files.map((file) => {
    if (file.path !== path) {
      return file
    }
    previousState = file.viewerViewedState ?? 'UNVIEWED'
    return { ...file, viewerViewedState }
  })
  if (previousState === undefined || previousState === viewerViewedState) {
    return previousState
  }
  touchWorkItemDetailsCache(cacheKey, {
    ...prev,
    details: { ...prev.details, files: nextFiles },
    error: undefined,
    errorCode: undefined
  })
  return previousState
}

export function patchCachedPRChecks(
  cacheKey: string,
  checks: PRCheckDetail[],
  refreshedOwner?: GitHubWorkItem
): void {
  const prev = workItemDetailsCache.get(cacheKey)
  if (!prev?.details) {
    return
  }
  const { item } = prev.details
  // Why: the owner's summary can cover more checks than the rows, but only describes its own head.
  const ownerSummary =
    refreshedOwner?.headSha === item.headSha ? refreshedOwner?.checksSummary : undefined
  const headMoved = Boolean(
    refreshedOwner?.headSha && item.headSha && refreshedOwner.headSha !== item.headSha
  )
  const checksSummary = ownerSummary ?? summarizeProviderChecks(checks)
  const refreshedItem = {
    ...item,
    // Why: a failed owner read has no summary and repeats the merge state the page was opened with.
    // A REST fallback read omits the review decision, which keeps its last value. It also omits
    // mergeable while GitHub computes it; an old value beside the new merge state could offer a merge.
    ...(refreshedOwner && ownerSummary
      ? omitUndefinedValues({
          mergeable:
            refreshedOwner.mergeable ?? (refreshedOwner.mergeStateStatus ? 'UNKNOWN' : undefined),
          mergeStateStatus: refreshedOwner.mergeStateStatus,
          reviewDecision: refreshedOwner.reviewDecision,
          autoMergeEnabled: refreshedOwner.autoMergeEnabled
        })
      : {}),
    checksSummary,
    checksStatus: checksSummary.state === 'none' ? ('neutral' as const) : checksSummary.state
  }
  touchWorkItemDetailsCache(cacheKey, {
    ...prev,
    details: {
      ...prev.details,
      checks,
      item: refreshedOwner ? projectPRCheckOwner(refreshedOwner, refreshedItem) : refreshedItem
    },
    fetchedAt: prev.fetchedAt && Date.now(),
    // Why: checks read for a newer push would otherwise stay beside the old push's details.
    rereadOwed: headMoved ? true : prev.rereadOwed,
    error: undefined,
    errorCode: undefined
  })
}

export function keepOwnPRState(
  cacheKey: string | null,
  state: GitHubWorkItem['state'],
  refused?: boolean
): void {
  const prev = cacheKey ? workItemDetailsCache.get(cacheKey) : undefined
  if (cacheKey && prev?.details) {
    const before = prev.ownChange
    // Shown again after a refusal, `state` is not news; only the refused change itself goes.
    const ownChange = !refused
      ? { state, updatedAt: new Date().toISOString(), before }
      : before?.state === state
        ? before
        : before?.before
    touchWorkItemDetailsCache(cacheKey, { ...prev, ownChange })
  }
}

/** A read cannot have seen a change made after it began. */
export function ownChangeSince(
  startedAt: number,
  change: OwnPRChange | undefined
): OwnPRChange | undefined {
  return change && Date.parse(change.updatedAt) > startedAt
    ? { ...change, before: ownChangeSince(startedAt, change.before) }
    : undefined
}

export function patchCachedPRReviewRequests(
  cacheKey: string,
  reviewRequests: GitHubAssignableUser[]
): void {
  const prev = workItemDetailsCache.get(cacheKey)
  if (!prev?.details) {
    return
  }
  touchWorkItemDetailsCache(cacheKey, {
    ...prev,
    details: {
      ...prev.details,
      item: { ...prev.details.item, reviewRequests }
    },
    fetchedAt: prev.fetchedAt && Date.now(),
    error: undefined,
    errorCode: undefined
  })
}

// A user-started read (Refresh) retries its own superseded attempt; keyed by the request, so the mark ends with it.
const userActionDetailsReads = new WeakSet<Promise<GitHubWorkItemDetails | null>>()
export function markUserActionWorkItemDetailsRead(
  read: Promise<GitHubWorkItemDetails | null>
): void {
  userActionDetailsReads.add(read)
}

// An issue's saved body drops `pending` so a read started before it settles superseded.
// A retired ordinary read owes one replacement; a retired Refresh read is retried by its own loop.
export function patchCachedWorkItemBody(
  cacheKey: string,
  body: string,
  representation?: GitHubDescriptionSaved
): void {
  const prev = workItemDetailsCache.get(cacheKey)
  if (!prev?.details) {
    return
  }
  const supersedesRead = prev.details.item.type === 'issue'
  const retiresOrdinaryRead =
    supersedesRead && prev.pending !== undefined && !userActionDetailsReads.has(prev.pending)
  touchWorkItemDetailsCache(cacheKey, {
    ...prev,
    details: { ...prev.details, body, ...representation },
    fetchedAt: prev.fetchedAt && Date.now(),
    pending: supersedesRead ? undefined : prev.pending,
    rereadOwed: retiresOrdinaryRead ? true : prev.rereadOwed,
    error: undefined,
    errorCode: undefined
  })
}

// Share event listeners across dialogs and unsubscribe on HMR to avoid accumulating subscriptions.
let workItemMutatedUnsub: (() => void) | undefined
let workItemDetailsCacheEventUnsub: (() => void) | undefined
if (typeof window !== 'undefined' && window.api?.gh?.onWorkItemMutated) {
  workItemMutatedUnsub = window.api.gh.onWorkItemMutated((payload) => {
    invalidateWorkItemDetailsCacheByMatch({
      repoPath: payload.repoPath,
      repoId: payload.repoId,
      type: payload.type,
      number: payload.number
    })
  })
  workItemDetailsCacheEventUnsub = onGitHubWorkItemDetailsCacheMutation((payload) => {
    invalidateWorkItemDetailsCacheByMatch(payload)
  })
}
if (import.meta !== undefined && import.meta.hot) {
  import.meta.hot.dispose(() => {
    workItemMutatedUnsub?.()
    workItemDetailsCacheEventUnsub?.()
  })
}

export const EMPTY_VIEWED_PATHS: ReadonlySet<string> = new Set()

export function settleWorkItemComment(key: string, comment: PRComment): void {
  const previous = workItemDetailsCache.get(key)
  const comments = optimisticWorkItemComments.get(key) ?? []
  optimisticWorkItemComments.set(key, [
    ...comments.filter((item) => item.id !== comment.id),
    comment
  ])
  const details = previous?.details
  touchWorkItemDetailsCache(key, {
    ...previous,
    fetchedAt: 0,
    error: details ? undefined : previous?.error,
    errorCode: details ? undefined : previous?.errorCode,
    details: details
      ? {
          ...details,
          comments: [...details.comments.filter((item) => item.id !== comment.id), comment]
        }
      : null
  })
}

/**
 * After a read of all comments: one that it lists needs no copy here, and one that was sent well
 * before it and is not listed was deleted on GitHub.
 */
export function forgetReadComments(
  key: string,
  read: readonly PRComment[],
  readStartedAt: number
): void {
  const sent = optimisticWorkItemComments.get(key)
  if (!sent) {
    return
  }
  const listed = new Set(read.map(({ id }) => id))
  const maybeNotListedYet = readStartedAt - 30_000
  optimisticWorkItemComments.set(
    key,
    sent.filter(({ id, createdAt }) => !listed.has(id) && Date.parse(createdAt) > maybeNotListedYet)
  )
}
