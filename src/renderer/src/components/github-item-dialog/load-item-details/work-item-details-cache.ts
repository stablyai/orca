import type { PRComment } from '../../../../../shared/github/comments/comment-types'
import type { PRCheckDetail } from '../../../../../shared/github/checks/check-types'
import type {
  GitHubAssignableUser,
  GitHubPRFileViewedState
} from '../../../../../shared/github/pull-requests/pull-request-types'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../../shared/github/repositories/repository-identity'
import { githubRepoIdentityKey } from '../../../../../shared/github/repositories/repository-identity-key'
import type {
  GitHubWorkItem,
  GitHubWorkItemDetails
} from '../../../../../shared/github/work-items/work-item-types'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import { onGitHubWorkItemDetailsCacheMutation } from '@/lib/work-items/github/github-work-item-details-cache-events'

// Bound cached details for instant reopen; refresh stale entries on open. See docs/gh-work-item-drawer-cache.md.
export const WORK_ITEM_DETAILS_CACHE_MAX = 50
export const WORK_ITEM_DETAILS_FRESH_MS = 30_000
export const WORK_ITEM_DETAILS_UNAVAILABLE_MESSAGE = 'Unable to load details for this GitHub item.'
export type WorkItemDetailsCacheEntry = {
  details: GitHubWorkItemDetails | null
  fetchedAt: number
  pending?: Promise<GitHubWorkItemDetails | null> & { isCurrent?: () => boolean }
  error?: string
  // Why: invalidation keeps the shown details but owes one fresh read; the read's start clears it.
  rereadOwed?: true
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
const workItemDetailsCacheListeners = new Set<() => void>()
export function subscribeWorkItemDetailsCache(listener: () => void): () => void {
  workItemDetailsCacheListeners.add(listener)
  return () => {
    workItemDetailsCacheListeners.delete(listener)
  }
}
function notifyWorkItemDetailsCache(): void {
  for (const listener of workItemDetailsCacheListeners) {
    listener()
  }
}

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
  skipChecksAndComments?: boolean
}): string {
  // NUL-separate routing axes to prevent key collisions; keep repoPath second for path-only invalidation events.
  const sourceKey = args.ownerRepo
    ? githubRepoIdentityKey(args.ownerRepo)
    : (args.issueSourcePreference ?? 'auto')
  const modeParts = args.skipChecksAndComments ? ['no-checks-comments'] : []
  const keyParts = args.sourceCacheScope
    ? [args.repoId, args.repoPath, args.sourceCacheScope, sourceKey, ...modeParts, args.type]
    : [args.repoId, args.repoPath, sourceKey, ...modeParts, args.type]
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
  notifyWorkItemDetailsCache()
}

export function invalidateWorkItemDetailsCacheForKey(key: string): void {
  const existed = markWorkItemDetailsRereadOwed(key)
  if (existed) {
    notifyWorkItemDetailsCache()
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
    notifyWorkItemDetailsCache()
  }
}

export function patchCachedPRFileViewedState(
  cacheKey: string,
  path: string,
  viewerViewedState: GitHubPRFileViewedState
): GitHubPRFileViewedState | undefined {
  let primaryPreviousState: GitHubPRFileViewedState | undefined
  for (const key of siblingWorkItemDetailsCacheKeys(cacheKey)) {
    const prev = workItemDetailsCache.get(key)
    const files = prev?.details?.files
    if (!prev?.details || !files) {
      continue
    }
    let previousState: GitHubPRFileViewedState | undefined
    const nextFiles = files.map((file) => {
      if (file.path !== path) {
        return file
      }
      previousState = file.viewerViewedState ?? 'UNVIEWED'
      return { ...file, viewerViewedState }
    })
    if (key === cacheKey) {
      primaryPreviousState = previousState
    }
    if (previousState === undefined || previousState === viewerViewedState) {
      continue
    }
    touchWorkItemDetailsCache(key, {
      ...prev,
      details: { ...prev.details, files: nextFiles },
      error: undefined
    })
  }
  return primaryPreviousState
}

export function patchCachedPRChecks(cacheKey: string, checks: PRCheckDetail[]): void {
  const prev = workItemDetailsCache.get(cacheKey)
  if (!prev?.details) {
    return
  }
  touchWorkItemDetailsCache(cacheKey, {
    ...prev,
    details: { ...prev.details, checks },
    fetchedAt: Date.now(),
    error: undefined
  })
}

function siblingWorkItemDetailsCacheKeys(cacheKey: string): string[] {
  const parts = cacheKey.split('\0')
  if (parts.length < 3) {
    return [cacheKey]
  }
  const sibling =
    parts.at(-3) === 'no-checks-comments'
      ? [...parts.slice(0, -3), ...parts.slice(-2)].join('\0')
      : [...parts.slice(0, -2), 'no-checks-comments', ...parts.slice(-2)].join('\0')
  return [cacheKey, sibling]
}

export function patchCachedPRReviewRequests(
  cacheKey: string,
  reviewRequests: GitHubAssignableUser[]
): void {
  for (const key of siblingWorkItemDetailsCacheKeys(cacheKey)) {
    const prev = workItemDetailsCache.get(key)
    if (!prev?.details) {
      continue
    }
    touchWorkItemDetailsCache(key, {
      ...prev,
      details: {
        ...prev.details,
        item: { ...prev.details.item, reviewRequests }
      },
      fetchedAt: Date.now(),
      error: undefined
    })
  }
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
  representation?: { bodyImageUrls?: Record<string, string> }
): void {
  for (const key of siblingWorkItemDetailsCacheKeys(cacheKey)) {
    const prev = workItemDetailsCache.get(key)
    if (!prev?.details) {
      continue
    }
    const supersedesRead = prev.details.item.type === 'issue'
    const retiresOrdinaryRead =
      supersedesRead && prev.pending !== undefined && !userActionDetailsReads.has(prev.pending)
    touchWorkItemDetailsCache(key, {
      ...prev,
      details: { ...prev.details, body, ...representation },
      fetchedAt: Date.now(),
      pending: supersedesRead ? undefined : prev.pending,
      rereadOwed: retiresOrdinaryRead ? true : prev.rereadOwed,
      error: undefined
    })
  }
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
    error: undefined,
    details: details
      ? {
          ...details,
          comments: [...details.comments.filter((item) => item.id !== comment.id), comment]
        }
      : null
  })
}
