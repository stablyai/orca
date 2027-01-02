import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import {
  getRepoExecutionHostId,
  parseRoutableExecutionHostId
} from '#shared/execution-host/execution-host'
import type { GitHubRepositoryIdentity } from '#shared/github/repositories/repository-identity'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import {
  GitHubWorkItemTargetError,
  matchesGitHubWorkItemTarget,
  resolveGitHubItemUrlRepository,
  resolveGitHubWorkItemTarget,
  type GitHubWorkItemTarget
} from '#shared/github/work-items/work-item-target'
import type { GitHubWorkItemDetails } from '#shared/github/work-items/work-item-types'
import type { Repo } from '#shared/repository/repo-types'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { TypedReplyMethod } from '#shared/rpc-contract/rpc-typed-call'
import { useTranslate } from '@/i18n/use-translate'
import { callGitHubTargetOperation } from '@/lib/work-items/github/github-work-item-target-request'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { CACHE_TTL } from '@/store/github/cache/cache-policy'
import {
  type WorkItemDetailsCacheEntry,
  getWorkItemDetailsCacheKey,
  invalidateWorkItemDetailsCacheForKey,
  patchCachedWorkItemBody,
  subscribeWorkItemDetailsCache,
  workItemDetailsCache
} from '@/lib/work-items/github/work-item-details-cache'
import { startWorkItemDetailsFetch } from '@/lib/work-items/github/work-item-details-fetch-settle'

type SidebarDetailsPR = Pick<PRInfo, 'number' | 'prRepo' | 'url'> &
  Partial<Pick<PRInfo, 'updatedAt' | 'headSha'>>

type PendingReadRevision = {
  dispatchedRevision: string
  updatedAt?: string
  followUpPR?: SidebarDetailsPR
}

// WeakMaps follow the in-flight promise, settled details, and cache entry lifetimes with no leaks.
const pendingReadRevisions = new WeakMap<
  Promise<GitHubWorkItemDetails | null>,
  PendingReadRevision
>()
const detailsDispatchedAt = new WeakMap<GitHubWorkItemDetails, number>()
const failedRevisionByEntry = new WeakMap<WorkItemDetailsCacheEntry, string>()
const activeSidebarDetailsSubscribers = new Map<string, number>()
const NOOP_UNSUBSCRIBE = () => {}

function attachSidebarDetailsSubscriber(cacheKey: string): () => void {
  let active = true
  activeSidebarDetailsSubscribers.set(
    cacheKey,
    (activeSidebarDetailsSubscribers.get(cacheKey) ?? 0) + 1
  )
  return () => {
    if (!active) {
      return
    }
    active = false
    const next = (activeSidebarDetailsSubscribers.get(cacheKey) ?? 0) - 1
    if (next > 0) {
      activeSidebarDetailsSubscribers.set(cacheKey, next)
    } else {
      activeSidebarDetailsSubscribers.delete(cacheKey)
    }
  }
}

export function hasActivePullRequestSidebarDetailsSubscriber(cacheKey: string): boolean {
  return (activeSidebarDetailsSubscribers.get(cacheKey) ?? 0) > 0
}

export function callSidebarGitHub<
  P extends Record<string, unknown>,
  Method extends TypedReplyMethod
>(
  repo: Repo,
  method: Method,
  params: P,
  localFn: (
    args: {
      repoPath: string
      repoId: string
      repoOwnerExecutionHostId: string
      ownerRepo?: GitHubRepositoryIdentity
      wakeWslDistro?: boolean
    } & P
  ) => Promise<RpcResultByMethod[Method]>,
  opts?: {
    ownerRepo?: GitHubRepositoryIdentity | null
    read?: boolean
    canonical?: boolean
    wakeWslDistro?: boolean
  }
): Promise<RpcResultByMethod[Method]> {
  const hostId = getRepoExecutionHostId(repo)
  const host = parseRoutableExecutionHostId(hostId)
  if (!host) {
    return Promise.reject(new Error('Unresolved repository host'))
  }
  const base = {
    repoPath: repo.path,
    repoId: repo.id,
    repoOwnerExecutionHostId: hostId,
    ...(opts?.wakeWslDistro ? { wakeWslDistro: true } : {}),
    ...params
  }
  return callGitHubTargetOperation<Method>({
    target: runtimeTargetForOwnerEnvironment(host.kind === 'runtime' ? host.environmentId : null),
    ownerRepo: opts?.ownerRepo ?? undefined,
    expectedGhAccount: method === 'github.workItemDetails' ? (repo.ghAccount ?? null) : undefined,
    method,
    params: { repo: repo.id, ...params },
    read: opts?.read,
    canonical: opts?.canonical,
    local: (exact) => localFn({ ...base, ...exact })
  })
}

function resolveSidebarDetailsTarget(pr: SidebarDetailsPR): GitHubWorkItemTarget | null {
  return resolveGitHubWorkItemTarget({
    type: 'pr',
    number: pr.number,
    url: pr.url,
    prRepo: pr.prRepo
  })
}

export function getSidebarWorkItemDetailsCacheKey(
  repo: Repo,
  pr: Pick<PRInfo, 'number' | 'prRepo'> & { url?: string }
): string {
  const ownerRepo = pr.prRepo ?? (pr.url ? resolveGitHubItemUrlRepository({ url: pr.url }) : null)
  return getWorkItemDetailsCacheKey({
    repoId: repo.id,
    repoPath: repo.path,
    sourceCacheScope: JSON.stringify([getRepoExecutionHostId(repo), repo.ghAccount]),
    issueSourcePreference: undefined,
    ownerRepo,
    type: 'pr',
    number: pr.number
  })
}

function loadSidebarDetails(
  repo: Repo,
  pr: SidebarDetailsPR,
  opts?: { wakeWslDistro?: boolean }
): Promise<GitHubWorkItemDetails | null> {
  const target = resolveSidebarDetailsTarget(pr)
  return callSidebarGitHub(
    repo,
    'github.workItemDetails',
    { number: pr.number, type: 'pr' as const },
    (args) => window.api.gh.workItemDetails(args),
    {
      ownerRepo: target?.repository ?? pr.prRepo,
      read: true,
      canonical: false,
      wakeWslDistro: opts?.wakeWslDistro
    }
  )
}

function getPRCardRevision(pr: Partial<Pick<PRInfo, 'updatedAt' | 'headSha'>>): string {
  return `${pr.updatedAt ?? ''}\0${pr.headSha ?? ''}`
}

function didPRCardMove(
  pr: Partial<Pick<PRInfo, 'updatedAt' | 'headSha'>>,
  details: GitHubWorkItemDetails
): boolean {
  const updatedAtMoved = Boolean(pr.updatedAt && details.item.updatedAt !== pr.updatedAt)
  const detailsHeadSha = details.item.headSha ?? details.headSha
  const headShaMoved = Boolean(pr.headSha && detailsHeadSha !== pr.headSha)
  return updatedAtMoved || headShaMoved
}

function startSidebarDetailsFetch(
  cacheKey: string,
  repo: Repo,
  pr: SidebarDetailsPR,
  opts?: { wakeWslDistro?: boolean }
) {
  const target = resolveSidebarDetailsTarget(pr)
  const dispatchedAt = Date.now()
  const dispatchedRevision = getPRCardRevision(pr)
  const revisionState: PendingReadRevision = { dispatchedRevision, updatedAt: pr.updatedAt }
  const followUpIfNeeded = (details: GitHubWorkItemDetails | null) => {
    const next = revisionState.followUpPR
    if (!next || (details && !didPRCardMove(next, details))) {
      return
    }
    // Use the revision that moved, even if the first subscriber still has the old card.
    if (hasActivePullRequestSidebarDetailsSubscriber(cacheKey)) {
      startSidebarDetailsFetch(cacheKey, repo, next)
    } else {
      invalidateWorkItemDetailsCacheForKey(cacheKey)
    }
  }
  const attempt = startWorkItemDetailsFetch(cacheKey, () => loadSidebarDetails(repo, pr, opts), {
    target,
    onAccepted: (acceptedDetails) => {
      detailsDispatchedAt.set(acceptedDetails, dispatchedAt)
      followUpIfNeeded(acceptedDetails)
    },
    onFailed: () => {
      const settledEntry = workItemDetailsCache.get(cacheKey)
      if (!settledEntry || settledEntry.pending) {
        return
      }
      failedRevisionByEntry.set(settledEntry, dispatchedRevision)
      followUpIfNeeded(settledEntry.details)
    }
  })
  pendingReadRevisions.set(attempt.pending, revisionState)
  return attempt
}

export function refreshPullRequestSidebarDetails(
  repo: Repo,
  pr: SidebarDetailsPR
): Promise<unknown> {
  const cacheKey = getSidebarWorkItemDetailsCacheKey(repo, pr)
  return startSidebarDetailsFetch(cacheKey, repo, pr, { wakeWslDistro: true }).settled
}

export function usePullRequestSidebarDetails(
  repo: Repo | null,
  pr: PRInfo | null,
  visible: boolean,
  prFetchedAt?: number
) {
  const t = useTranslate()
  const cacheKey = repo && pr ? getSidebarWorkItemDetailsCacheKey(repo, pr) : null
  const target = pr ? resolveSidebarDetailsTarget(pr) : null
  const subscribeDetails = useCallback(
    (onStoreChange: () => void) => {
      if (!visible || !cacheKey) {
        return NOOP_UNSUBSCRIBE
      }
      const detach = attachSidebarDetailsSubscriber(cacheKey)
      const unsubscribe = subscribeWorkItemDetailsCache(onStoreChange)
      return () => {
        unsubscribe()
        detach()
      }
    },
    [visible, cacheKey]
  )
  const cachedEntry = useSyncExternalStore(
    subscribeDetails,
    useCallback(
      () => (visible && cacheKey ? workItemDetailsCache.get(cacheKey) : undefined),
      [visible, cacheKey]
    )
  )
  const cachedDetails = cachedEntry?.details ?? null
  const rejectedCache = Boolean(
    cachedDetails && target && !matchesGitHubWorkItemTarget(cachedDetails.item, target)
  )
  const details = rejectedCache ? null : cachedDetails
  const pending = Boolean(cachedEntry?.pending)
  const rawError =
    visible && cacheKey && !details && !pending
      ? rejectedCache && target
        ? new GitHubWorkItemTargetError(target).message
        : (cachedEntry?.error ?? null)
      : null
  const error =
    cachedEntry?.errorCode === 'unavailable' && rawError
      ? t(
          'auto.components.GitHubItemDialog.unableToLoadDetails',
          'Unable to load details for this GitHub item.'
        )
      : rawError
  const loading = Boolean(visible && cacheKey && !details && (pending || !rawError))

  // Invalidation keeps shown details without changing fetch inputs; deriving this starts the one owed read.
  const needsReread = Boolean(
    visible && cacheKey && (!cachedEntry || (cachedEntry.rereadOwed && !cachedEntry.pending))
  )

  const liveRef = useRef({ repo, pr, cacheKey })
  useEffect(() => {
    liveRef.current = { repo, pr, cacheKey }
  })
  // Retry a failed details entry only on a new panel entry (mount, visibility return, or PR switch),
  // never on background prFetchedAt/card updates while staying mounted.
  const lastCardRef = useRef<{ key: string; revision: string } | null>(null)

  useEffect(() => {
    const { repo: r, pr: p, cacheKey: key } = liveRef.current
    if (!visible || !key || !r || !p) {
      lastCardRef.current = null
      return
    }
    const currentRevision = getPRCardRevision(p)
    const isNewEntry = lastCardRef.current?.key !== key
    const cardChanged = isNewEntry || lastCardRef.current?.revision !== currentRevision
    if (cardChanged) {
      lastCardRef.current = { key, revision: currentRevision }
    }
    const current = workItemDetailsCache.get(key)
    if (current?.pending) {
      const pendingMeta = pendingReadRevisions.get(current.pending)
      if (cardChanged && pendingMeta && pendingMeta.dispatchedRevision !== currentRevision) {
        const latest = (pendingMeta.followUpPR ?? pendingMeta).updatedAt
        if (Date.parse(p.updatedAt ?? '') < Date.parse(latest ?? '')) {
          return
        }
        pendingMeta.followUpPR = p
      }
      return
    }
    const failedRevision = current ? failedRevisionByEntry.get(current) : undefined
    if (
      failedRevision !== undefined &&
      !isNewEntry &&
      (!cardChanged || failedRevision === currentRevision)
    ) {
      return
    }
    const detailsBaselineFetchedAt = current?.details
      ? (detailsDispatchedAt.get(current.details) ?? current.fetchedAt)
      : 0
    const cardMoved = Boolean(
      current?.details &&
      prFetchedAt !== undefined &&
      detailsBaselineFetchedAt < prFetchedAt &&
      didPRCardMove(p, current.details)
    )
    const expired = Boolean(current?.details && Date.now() - current.fetchedAt > CACHE_TTL)
    const retryFailedOnEntry = isNewEntry && (!current?.details || Boolean(current.error))
    const retryColdOnRevisionAdvance = !current?.details && failedRevision !== undefined
    const due =
      !current ||
      retryFailedOnEntry ||
      retryColdOnRevisionAdvance ||
      Boolean(current.rereadOwed) ||
      cardMoved ||
      expired
    if (!due) {
      return
    }
    startSidebarDetailsFetch(key, r, p)
  }, [visible, cacheKey, prFetchedAt, pr?.updatedAt, pr?.headSha, needsReread])

  const reloadDetails = useCallback(() => {
    if (!cacheKey || !repo || !pr) {
      return
    }
    // Retry without userAction so loading shows and a second failure is reported inline.
    startSidebarDetailsFetch(cacheKey, repo, pr, { wakeWslDistro: true })
  }, [cacheKey, repo, pr])

  const setBody = useCallback(
    (body: string, bodyImageUrls?: Record<string, string>) => {
      if (!cacheKey || !repo || !pr) {
        return
      }
      const existing = workItemDetailsCache.get(cacheKey)
      if (!existing?.details) {
        startSidebarDetailsFetch(cacheKey, repo, pr)
        return
      }
      const hadPending = Boolean(existing.pending)
      patchCachedWorkItemBody(cacheKey, body, bodyImageUrls ? { bodyImageUrls } : undefined)
      if (hadPending) {
        invalidateWorkItemDetailsCacheForKey(cacheKey)
      }
    },
    [cacheKey, repo, pr]
  )

  return {
    details,
    /** When the read behind `details` began; 0 when unknown, as after a local change to them. */
    readAt: (details && detailsDispatchedAt.get(details)) ?? 0,
    loading,
    error,
    hasFailedRead: Boolean(cachedEntry?.failedReads),
    reloadDetails,
    setBody
  }
}
