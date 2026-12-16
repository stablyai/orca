import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import {
  getRepoExecutionHostId,
  parseRoutableExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { GitHubRepositoryIdentity } from '../../../../../../shared/github/repositories/repository-identity'
import type { PRInfo } from '../../../../../../shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItemDetails } from '../../../../../../shared/github/work-items/work-item-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { callGitHubTargetOperation } from '@/lib/work-items/github/github-work-item-target-request'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { CACHE_TTL } from '@/store/github/cache/cache-policy'
import {
  getWorkItemDetailsCacheKey,
  invalidateWorkItemDetailsCacheForKey,
  patchCachedWorkItemBody,
  subscribeWorkItemDetailsCache,
  workItemDetailsCache
} from '@/components/github-item-dialog/load-item-details/work-item-details-cache'
import { startWorkItemDetailsFetch } from '@/components/github-item-dialog/load-item-details/work-item-details-fetch-settle'

export function callSidebarGitHub<P extends Record<string, unknown>, T>(
  repo: Repo,
  method: string,
  params: P,
  localFn: (
    args: {
      repoPath: string
      repoId: string
      repoOwnerExecutionHostId: string
      ownerRepo?: GitHubRepositoryIdentity
    } & P
  ) => Promise<T>,
  opts?: { ownerRepo?: GitHubRepositoryIdentity | null; read?: boolean }
): Promise<T> {
  const hostId = getRepoExecutionHostId(repo)
  const host = parseRoutableExecutionHostId(hostId)
  if (!host) {
    return Promise.reject(new Error('Unresolved repository host'))
  }
  const base = { repoPath: repo.path, repoId: repo.id, repoOwnerExecutionHostId: hostId, ...params }
  return callGitHubTargetOperation<T>({
    target: runtimeTargetForOwnerEnvironment(host.kind === 'runtime' ? host.environmentId : null),
    ownerRepo: opts?.ownerRepo ?? undefined,
    method,
    params: { repo: repo.id, ...params },
    read: opts?.read,
    local: (exact) => localFn(exact.ownerRepo ? { ...base, ownerRepo: exact.ownerRepo } : base)
  })
}

export const copyText = (text: string, ok: string): void => {
  void window.api.ui.writeClipboardText(text).then(
    () => toast.success(ok),
    () => toast.error(translate('pullRequestSidebar.copyFailed', 'Could not copy'))
  )
}

export function getSidebarWorkItemDetailsCacheKey(
  repo: Repo,
  pr: Pick<PRInfo, 'number' | 'prRepo'>
): string {
  return getWorkItemDetailsCacheKey({
    repoId: repo.id,
    repoPath: repo.path,
    sourceCacheScope: getRepoExecutionHostId(repo),
    issueSourcePreference: undefined,
    ownerRepo: pr.prRepo,
    type: 'pr',
    number: pr.number
  })
}

function loadSidebarDetails(
  repo: Repo,
  pr: Pick<PRInfo, 'number' | 'prRepo'>
): Promise<GitHubWorkItemDetails | null> {
  return callSidebarGitHub(
    repo,
    'github.workItemDetails',
    { number: pr.number, type: 'pr' as const },
    window.api.gh.workItemDetails,
    { ownerRepo: pr.prRepo, read: true }
  )
}

function didPRCardMove(pr: PRInfo, details: GitHubWorkItemDetails): boolean {
  const updatedAtMoved = Boolean(pr.updatedAt && details.item.updatedAt !== pr.updatedAt)
  const detailsHeadSha = details.item.headSha ?? details.headSha
  const headShaMoved = Boolean(pr.headSha && detailsHeadSha !== pr.headSha)
  return updatedAtMoved || headShaMoved
}

/** Forces a fresh sidebar PR details read into the shared module cache (used by manual Refresh). */
export function refreshPullRequestSidebarDetails(
  repo: Repo,
  pr: Pick<PRInfo, 'number' | 'prRepo'>
): Promise<unknown> {
  const cacheKey = getSidebarWorkItemDetailsCacheKey(repo, pr)
  return startWorkItemDetailsFetch(cacheKey, () => loadSidebarDetails(repo, pr)).settled
}

export function usePullRequestSidebarDetails(
  repo: Repo | null,
  pr: PRInfo | null,
  visible: boolean,
  prFetchedAt?: number
) {
  const t = useTranslate()
  const cacheKey = repo && pr ? getSidebarWorkItemDetailsCacheKey(repo, pr) : null
  const cachedEntry = useSyncExternalStore(
    subscribeWorkItemDetailsCache,
    useCallback(() => (cacheKey ? workItemDetailsCache.get(cacheKey) : undefined), [cacheKey])
  )
  const details = cachedEntry?.details ?? null
  const pending = Boolean(cachedEntry?.pending)
  const rawError = visible && cacheKey && !details && !pending ? (cachedEntry?.error ?? null) : null
  const error =
    cachedEntry?.errorCode === 'unavailable' && rawError
      ? t('pullRequestSidebar.couldNotLoadDetails', "Couldn't load details")
      : rawError
  const loading = Boolean(visible && cacheKey && !details && (pending || !cachedEntry?.error))

  // Invalidation keeps shown details without changing fetch inputs; a tick starts the one owed read.
  const [refetchTick, setRefetchTick] = useState(0)
  useEffect(() => {
    if (visible && cacheKey && (!cachedEntry || (cachedEntry.rereadOwed && !cachedEntry.pending))) {
      setRefetchTick((n) => n + 1)
    }
  }, [visible, cacheKey, cachedEntry])

  const liveRef = useRef({ repo, pr, cacheKey })
  useEffect(() => {
    liveRef.current = { repo, pr, cacheKey }
  })
  // Retry a failed details entry only on a new panel entry (mount, visibility return, or PR switch),
  // never on background prFetchedAt/card updates while staying mounted.
  const lastEntryKeyRef = useRef<string | null>(null)

  useEffect(() => {
    const { repo: r, pr: p, cacheKey: key } = liveRef.current
    if (!visible || !key || !r || !p) {
      lastEntryKeyRef.current = null
      return
    }
    const isNewEntry = lastEntryKeyRef.current !== key
    lastEntryKeyRef.current = key
    const current = workItemDetailsCache.get(key)
    if (current?.pending) {
      return
    }
    const cardMoved = Boolean(
      current?.details &&
      prFetchedAt !== undefined &&
      current.fetchedAt < prFetchedAt &&
      didPRCardMove(p, current.details)
    )
    const expired = Boolean(current?.details && Date.now() - current.fetchedAt > CACHE_TTL)
    const retryFailedOnEntry = isNewEntry && (!current?.details || Boolean(current.error))
    const due =
      !current || retryFailedOnEntry || Boolean(current.rereadOwed) || cardMoved || expired
    if (!due) {
      return
    }
    startWorkItemDetailsFetch(key, () => loadSidebarDetails(r, p))
  }, [visible, cacheKey, prFetchedAt, pr?.updatedAt, pr?.headSha, refetchTick])

  const reloadDetails = useCallback(() => {
    const { repo: r, pr: p, cacheKey: key } = liveRef.current
    if (!key || !r || !p) {
      return
    }
    // Retry without userAction so loading shows and a second failure is reported inline.
    startWorkItemDetailsFetch(key, () => loadSidebarDetails(r, p))
  }, [])

  const setBody = useCallback((body: string, bodyImageUrls?: Record<string, string>) => {
    const { repo: r, pr: p, cacheKey: key } = liveRef.current
    if (!key || !r || !p) {
      return
    }
    const existing = workItemDetailsCache.get(key)
    if (!existing?.details) {
      startWorkItemDetailsFetch(key, () => loadSidebarDetails(r, p))
      return
    }
    const hadPending = Boolean(existing.pending)
    patchCachedWorkItemBody(key, body, bodyImageUrls ? { bodyImageUrls } : undefined)
    if (hadPending) {
      invalidateWorkItemDetailsCacheForKey(key)
    }
  }, [])

  return { details, loading, error, reloadDetails, setBody }
}
