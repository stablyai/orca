import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { isWslDistroNotRunningRefusal } from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import type { Translate } from '@/i18n/use-translate'
import type { PRComment } from '#shared/github/comments/comment-types'
import {
  GitHubWorkItemTargetError,
  matchesGitHubWorkItemTarget,
  requireGitHubWorkItemTargetDetails,
  type GitHubWorkItemTarget
} from '#shared/github/work-items/work-item-target'
import { keepLoadedDescription } from '#shared/github/work-items/keep-loaded-description'
import {
  githubTaskRpcOptions,
  type GitHubTaskTarget
} from '@/lib/work-items/github/github-task-target'
import type {
  GitHubWorkItem,
  GitHubWorkItemDetails
} from '#shared/github/work-items/work-item-types'
import type { GitHubTaskRecordCache } from '@/store/github/task-records/task-record-cache'
import type { TaskBinding } from '@/store/github/task-records/task-record-model'
import { lookupGitHubWorkItemDetailsForSource } from '@/lib/work-items/github/github-work-item-source-lookup'
import { gitHubSlugApiForTarget } from '@/runtime/repository-github/github-slug-owner-api'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { projectViewErrorMessage } from '@/lib/work-items/github/project-view-error-copy'
import {
  type WorkItemDetailsCacheEntry,
  WORK_ITEM_DETAILS_UNAVAILABLE_MESSAGE,
  forgetReadComments,
  WORK_ITEM_DETAILS_FRESH_MS,
  markUserActionWorkItemDetailsRead,
  touchWorkItemDetailsCache,
  workItemDetailsCache,
  withWorkItemDetailsItem
} from './work-item-details-cache'

export async function loadCanonicalGitHubTaskDetails(
  cache: GitHubTaskRecordCache,
  binding: TaskBinding,
  target: GitHubTaskTarget,
  accepts: () => boolean
): Promise<GitHubWorkItemDetails | null> {
  const loaded: { details: GitHubWorkItemDetails | null; refusal?: unknown } = { details: null }
  const accepted = await cache.readCanonical(target.item, binding, async (owned) => {
    // A failed required read is a failed Refresh, never an empty conversation or a raw message.
    loaded.details = await lookupGitHubWorkItemDetailsForSource({
      repoPath: target.repo.path,
      repoId: target.repo.id,
      sourceContext: target.source,
      type: 'issue',
      number: target.item.number,
      ownerRepo: target.ownerRepo,
      expectedGhAccount: target.expectedGhAccount,
      canonical: true,
      accepts: () => accepts() && owned(),
      rpcOptions: githubTaskRpcOptions(readRuntimeStatuses, binding.observation.fence),
      wakeWslDistro: true
    }).catch((error: unknown) => {
      // Only a WSL refusal keeps its text, so Refresh can say why instead of a generic failure.
      loaded.refusal = isWslDistroNotRunningRefusal(error) ? error : undefined
      return null
    })
    return loaded.details && accepts() && owned()
      ? { ...target.item, ...loaded.details.item }
      : null
  })
  if (loaded.refusal) {
    throw loaded.refusal
  }
  // Stored as read; the dialog adds pending edits when it renders.
  return accepted && loaded.details
    ? withWorkItemDetailsItem(loaded.details, { ...target.item, ...loaded.details.item })
    : null
}

/** An ordinary lenient load, pinned to the connection its binding was captured on. */
export async function loadOrdinaryWorkItemDetails(
  args: Omit<Parameters<typeof lookupGitHubWorkItemDetailsForSource>[0], 'number' | 'type'> & {
    item: GitHubWorkItem
  },
  cache: GitHubTaskRecordCache,
  binding: TaskBinding | undefined
): Promise<GitHubWorkItemDetails | null> {
  const { item, ...lookup } = args
  const result = await lookupGitHubWorkItemDetailsForSource({
    ...lookup,
    number: item.number,
    type: item.type,
    canonical: false,
    ...(binding && {
      rpcOptions: githubTaskRpcOptions(readRuntimeStatuses, binding.observation.fence)
    })
  })
  return result && binding
    ? withWorkItemDetailsItem(result, cache.acceptSearch([{ ...item, ...result.item }], binding)[0])
    : result
}

/** A pull request outside every project: the Projects view's slug read, on the runtime whose search found it. */
export async function loadWorkItemDetailsBySlug(
  item: GitHubWorkItem,
  resource: GitHubWorkItemTarget,
  wakeWslDistro: boolean
): Promise<GitHubWorkItemDetails> {
  const { owner, repo, host } = resource.repository
  const result = await gitHubSlugApiForTarget(
    ipcOrRuntimeTargetForHostId(item.repoHostId) ?? { kind: 'local' }
  ).projectWorkItemDetailsBySlug({
    owner,
    repo,
    ...(host ? { host } : {}),
    number: resource.number,
    type: resource.type,
    wakeWslDistro
  })
  if (!result.ok) {
    throw new Error(projectViewErrorMessage(result.error))
  }
  // The slug read names the node id and no repository; keep the row's identity.
  return withWorkItemDetailsItem(result.details, {
    ...item,
    ...result.details.item,
    id: item.id,
    repoId: item.repoId,
    ...(resource.type === 'pr' ? { prRepo: resource.repository } : {})
  })
}

type FetchAcceptance = {
  /** A user-started read reports its own failure, so it never installs an inline load error. */
  userAction?: boolean
  target?: GitHubWorkItemTarget | null
  isCurrent?: () => boolean
  accepts?: (result: GitHubWorkItemDetails | null) => boolean
  onAccepted?: (result: GitHubWorkItemDetails) => void
}
export async function settleWorkItemDetailsFetch(
  args: FetchAcceptance & {
    detailsCacheKey: string
    inflight: Promise<GitHubWorkItemDetails | null>
  }
) {
  const { detailsCacheKey, inflight } = args
  const startedAt = Date.now()
  let result: GitHubWorkItemDetails | null = null
  let error: string | undefined
  let targetError = false
  let emptyAnswer = false
  try {
    result = await inflight
  } catch (err) {
    error = readIpcErrorDetail(err) ?? 'Failed to load details'
    targetError = err instanceof GitHubWorkItemTargetError
    emptyAnswer = err instanceof GitHubWorkItemTargetError && err.emptyAnswer
  }
  const prev = workItemDetailsCache.get(detailsCacheKey)
  if (prev?.pending !== inflight) {
    return { status: 'superseded' } as const
  }
  if (args.isCurrent?.() === false) {
    touchWorkItemDetailsCache(detailsCacheKey, { ...prev, pending: undefined })
    return { status: 'superseded' } as const
  }
  try {
    if (args.target && !error) {
      requireGitHubWorkItemTargetDetails(result, args.target)
    }
    if (args.accepts?.(result) === false) {
      touchWorkItemDetailsCache(detailsCacheKey, { ...prev, pending: undefined })
      return { status: 'superseded' } as const
    }
  } catch (err) {
    error = readIpcErrorDetail(err) ?? 'Failed to load details'
    targetError = err instanceof GitHubWorkItemTargetError
    emptyAnswer = err instanceof GitHubWorkItemTargetError && err.emptyAnswer
    result = null
  }
  // Offline and gone answer alike, so a loaded item stays shown.
  if (emptyAnswer && args.target && matchesGitHubWorkItemTarget(prev.details?.item, args.target)) {
    targetError = false
    error = undefined
  }
  if (error || result === null) {
    // An ordinary unavailable response keeps existing detail without introducing an error.
    touchWorkItemDetailsCache(detailsCacheKey, {
      ...prev,
      pending: undefined,
      fetchedAt: 0,
      failedReads: (prev.failedReads ?? 0) + 1,
      ...(targetError ? { details: null } : {}),
      ...(args.userAction
        ? {}
        : error
          ? { error, errorCode: undefined }
          : prev.details
            ? { error: undefined, errorCode: undefined }
            : { error: WORK_ITEM_DETAILS_UNAVAILABLE_MESSAGE, errorCode: 'unavailable' as const })
    })
    return { status: 'failed', error: error ?? WORK_ITEM_DETAILS_UNAVAILABLE_MESSAGE } as const
  }
  const details = keepLoadedDescription(result, prev.details)
  // An issue's read can stop early without saying so; a pull request's says it.
  if (result.item.type === 'pr' && result.commentsLoaded !== false) {
    forgetReadComments(detailsCacheKey, result.comments, startedAt)
  }
  touchWorkItemDetailsCache(detailsCacheKey, {
    ...prev,
    details,
    pending: undefined,
    error: undefined,
    errorCode: undefined,
    rereadOwed: undefined,
    failedReads: undefined,
    fetchedAt: Date.now()
  })
  args.onAccepted?.(details)
  return { status: 'accepted', details } as const
}

export function ensureWorkItemDetailsFetch(
  key: string,
  load: () => Promise<GitHubWorkItemDetails | null>,
  options: FetchAcceptance = {}
): void {
  if (options.isCurrent?.() === false) {
    return
  }
  const cached = workItemDetailsCache.get(key)
  if (cached?.pending) {
    if (cached.pending.isCurrent?.() !== false) {
      return
    }
  } else if (
    cached?.details &&
    !cached.rereadOwed &&
    (!options.target || matchesGitHubWorkItemTarget(cached.details.item, options.target)) &&
    Date.now() - cached.fetchedAt <= WORK_ITEM_DETAILS_FRESH_MS
  ) {
    return
  }
  startWorkItemDetailsFetch(key, load, options)
}

export function startWorkItemDetailsFetch(
  key: string,
  load: () => Promise<GitHubWorkItemDetails | null>,
  options: FetchAcceptance = {}
) {
  const inflight = Object.assign(Promise.resolve().then(load), { isCurrent: options.isCurrent })
  if (options.userAction) {
    markUserActionWorkItemDetailsRead(inflight)
  }
  const previous = workItemDetailsCache.get(key)
  touchWorkItemDetailsCache(key, {
    details: previous?.details ?? null,
    fetchedAt: previous?.fetchedAt ?? 0,
    pending: inflight,
    error: previous?.error,
    errorCode: previous?.errorCode,
    failedReads: previous?.failedReads
  })
  const settled = settleWorkItemDetailsFetch({ ...options, detailsCacheKey: key, inflight })
  return {
    settled,
    pending: inflight,
    cancel() {
      const current = workItemDetailsCache.get(key)
      if (current?.pending === inflight) {
        touchWorkItemDetailsCache(key, { ...current, pending: undefined })
      }
    }
  }
}

export function getAcceptedWorkItemDetails({
  cachedEntry,
  resource,
  workItem,
  opt
}: {
  cachedEntry: WorkItemDetailsCacheEntry | undefined
  resource: GitHubWorkItemTarget | null
  workItem: GitHubWorkItem | null
  opt: PRComment[]
}): GitHubWorkItemDetails | null {
  if (resource && cachedEntry?.error === new GitHubWorkItemTargetError(resource).message) {
    return null
  }
  if (workItem && resource && !matchesGitHubWorkItemTarget(workItem, resource)) {
    return null
  }
  const cachedDetails = cachedEntry?.details ?? null
  if (cachedDetails && resource && !matchesGitHubWorkItemTarget(cachedDetails.item, resource)) {
    return null
  }
  if (!cachedDetails) {
    return null
  }
  if (opt.length === 0) {
    return cachedDetails
  }
  const ids = new Set(cachedDetails.comments.map((c) => c.id))
  const missing = opt.filter((c) => !ids.has(c.id))
  if (missing.length === 0) {
    return cachedDetails
  }
  return {
    ...cachedDetails,
    comments: [...cachedDetails.comments, ...missing]
  }
}

export function resolveWorkItemDetailsError(
  invalidOrRejected: boolean,
  resource: GitHubWorkItemTarget | null,
  details: GitHubWorkItemDetails | null,
  cachedEntry: WorkItemDetailsCacheEntry | undefined,
  t: Translate
): string | null {
  if (invalidOrRejected) {
    return resource
      ? new GitHubWorkItemTargetError(resource).message
      : t(
          'auto.components.GitHubItemDialog.unableToIdentifyItem',
          'Unable to identify this GitHub item. Open it again from Tasks.'
        )
  }
  if (details) {
    return null
  }
  return cachedEntry?.errorCode === 'unavailable'
    ? t(
        'auto.components.GitHubItemDialog.unableToLoadDetails',
        'Unable to load details for this GitHub item.'
      )
    : (cachedEntry?.error ?? null)
}
