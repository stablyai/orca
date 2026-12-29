import { isPositiveSafeInteger } from '#shared/validation/positive-safe-integer'
import { isRecord } from '#shared/validation/record'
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
import type { GitHubDescriptionSaved } from '../../../../../shared/work-items/issue-mutation-types'
import { onGitHubWorkItemDetailsCacheMutation } from '@/lib/work-items/github/github-work-item-details-cache-events'
import { createListenerSet } from '../../../../../shared/collections/listener-set'

// Bound cached details for instant reopen; refresh stale entries on open.
export const WORK_ITEM_DETAILS_CACHE_MAX = 50
export const WORK_ITEM_DETAILS_FRESH_MS = 30_000
export const WORK_ITEM_DETAILS_UNAVAILABLE_MESSAGE = 'Unable to load details for this GitHub item.'
export type WorkItemDetailsCacheEntry = {
  details: GitHubWorkItemDetails | null
  fetchedAt: number
  pending?: Promise<GitHubWorkItemDetails | null> & { isCurrent?: () => boolean }
  error?: string
  errorCode?: 'unavailable' | 'targetUnavailable'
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

export function patchCachedPRChecks(cacheKey: string, checks: PRCheckDetail[]): void {
  const prev = workItemDetailsCache.get(cacheKey)
  if (!prev?.details) {
    return
  }
  touchWorkItemDetailsCache(cacheKey, {
    ...prev,
    details: { ...prev.details, checks },
    fetchedAt: Date.now(),
    error: undefined,
    errorCode: undefined
  })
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
    fetchedAt: Date.now(),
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
    fetchedAt: Date.now(),
    pending: supersedesRead ? undefined : prev.pending,
    rereadOwed: retiresOrdinaryRead ? true : prev.rereadOwed,
    error: undefined,
    errorCode: undefined
  })
}

// Only the details cache needs this notification. Never send comment text across windows.
type IssueCommentChange = {
  repositoryKey: string
  number: number
  deletedCommentId?: number
  unconfirmedDeleteId?: number
}
let commentChannel: BroadcastChannel | undefined
if (typeof window !== 'undefined' && window.BroadcastChannel) {
  try {
    commentChannel = new window.BroadcastChannel('orca:github-issue-comment-changed')
  } catch {
    // A restricted renderer can still refresh the current window.
  }
}
if (commentChannel) {
  commentChannel.onmessage = ({ data }: MessageEvent<unknown>) => {
    if (!isRecord(data)) {
      return
    }
    const { repositoryKey, number, deletedCommentId, unconfirmedDeleteId } = data
    if (
      typeof repositoryKey === 'string' &&
      repositoryKey &&
      !repositoryKey.includes('\0') &&
      isPositiveSafeInteger(number) &&
      (deletedCommentId === undefined || isPositiveSafeInteger(deletedCommentId)) &&
      (unconfirmedDeleteId === undefined || isPositiveSafeInteger(unconfirmedDeleteId))
    ) {
      applyIssueCommentChange({ repositoryKey, number, deletedCommentId, unconfirmedDeleteId })
    }
  }
}

function applyIssueCommentChange({
  repositoryKey,
  number,
  deletedCommentId,
  unconfirmedDeleteId
}: IssueCommentChange) {
  const suffix = `\0${repositoryKey}\0issue\0${number}`
  let matched = false
  for (const key of workItemDetailsCache.keys()) {
    if (!key.endsWith(suffix)) {
      continue
    }
    if (deletedCommentId) {
      transformIssueComments(key, (comments) => comments.filter((c) => c.id !== deletedCommentId))
    } else if (unconfirmedDeleteId) {
      // Keep the displayed row until a read succeeds. A local echo must not override that read.
      const posted = optimisticWorkItemComments.get(key)
      const echo = posted?.find((comment) => comment.id === unconfirmedDeleteId)
      const entry = workItemDetailsCache.get(key)
      if (posted && echo && entry?.details?.item.type === 'issue') {
        const { details } = entry
        if (!details.comments.some((comment) => comment.id === echo.id)) {
          workItemDetailsCache.set(key, {
            ...entry,
            details: { ...details, comments: [...details.comments, echo] }
          })
        }
        optimisticWorkItemComments.set(
          key,
          posted.filter((c) => c.id !== unconfirmedDeleteId)
        )
      }
    }
    markWorkItemDetailsRereadOwed(key)
    matched = true
  }
  if (matched) {
    workItemDetailsCacheListeners.notify()
  }
}

export function settleIssueCommentChange(
  change: IssueCommentChange,
  edit?: { key: string; id: number; body: string }
) {
  if (edit) {
    transformIssueComments(edit.key, (comments) =>
      comments.map((comment) =>
        comment.id === edit.id ? { ...comment, body: edit.body, bodyImageUrls: undefined } : comment
      )
    )
  }
  applyIssueCommentChange(change)
  try {
    commentChannel?.postMessage(change)
  } catch {
    // A closed channel cannot undo a successful GitHub write.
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
    commentChannel?.close()
    commentChannel = undefined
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
    errorCode: undefined,
    details: details
      ? {
          ...details,
          comments: [...details.comments.filter((item) => item.id !== comment.id), comment]
        }
      : null
  })
}

function transformIssueComments(key: string, apply: (comments: PRComment[]) => PRComment[]): void {
  const optimistic = optimisticWorkItemComments.get(key)
  if (optimistic) {
    optimisticWorkItemComments.set(key, apply(optimistic))
  }
  const entry = workItemDetailsCache.get(key)
  if (entry?.details?.item.type === 'issue') {
    workItemDetailsCache.set(key, {
      ...entry,
      details: { ...entry.details, comments: apply(entry.details.comments) }
    })
  }
}
