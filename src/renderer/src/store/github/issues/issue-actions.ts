import type { AppStoreGet, AppStoreSet } from '../../types'
import type { GitHubSlice } from '../github-slice-contract'
import { isWslDistroNotRunningRefusal } from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { callRuntimeRpc } from '../../../runtime/rpc/calls/runtime-rpc-call'
import { issueCacheSuffix, sourceScopedRepoCacheKey } from '../cache/cache-identity'
import { isFresh, withBoundedCacheEntry } from '../cache/cache-policy'
import { confirmedIssueEdits, inflightIssueRequests } from '../requests/request-coordination'
import { findRepoForGitHubOwner } from '../repositories/repository-routing'
import { getGitHubRepoLookupIndex } from '../repositories/github-repo-lookup-index'
import { normalizeExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import type { IssueInfo } from '#shared/github/pull-requests/pull-request-types'
import { hostedReviewOwnerIpcArgs } from '../../slices/hosted-review/hosted-review-cache-state'
import {
  getGitHubRepoSourceSettings,
  getGitHubSourceTarget,
  getGitHubWorkItemRequestContext
} from '../work-items/work-item-routing'

export const createIssueActions = (
  set: AppStoreSet,
  get: AppStoreGet
): Pick<GitHubSlice, 'fetchIssue'> => ({
  fetchIssue: async (repoPath, number, options) => {
    let repo: Repo | undefined
    if (options?.repoOwnerExecutionHostId) {
      const hostId = normalizeExecutionHostId(options.repoOwnerExecutionHostId)
      // An issue depends only on host and repo id, so any of the host's nested SSH twins will do.
      repo = hostId
        ? getGitHubRepoLookupIndex(get().repos).findOnHost(hostId, options.repoId, repoPath)
        : undefined
      if (!repo || (options.repoId && repo.id !== options.repoId)) {
        return null
      }
    } else {
      repo = findRepoForGitHubOwner(get(), options?.repoId, repoPath)
    }
    const repoId = options?.repoId ?? repo?.id
    const requestSettings = getGitHubRepoSourceSettings(get(), repo, options?.sourceContext)
    const cacheKey = sourceScopedRepoCacheKey({
      repoPath,
      repoId,
      suffix: issueCacheSuffix(number, options?.ownerRepo),
      settings: requestSettings,
      connectionId: repo?.connectionId,
      executionHostId: repo?.executionHostId,
      sourceContext: options?.sourceContext,
      hasRepoOwner: repo !== undefined
    })
    const cached = get().issueCache[cacheKey]
    const shownBeforeRead = cached?.data
    if (isFresh(cached)) {
      return cached.data
    }

    const inflightRequest = inflightIssueRequests.get(cacheKey)
    if (inflightRequest) {
      return inflightRequest
    }

    let request: Promise<IssueInfo | null> | undefined
    const isRetired = (): boolean =>
      request !== undefined && inflightIssueRequests.get(cacheKey) !== request
    request = (async () => {
      try {
        const requestContext = getGitHubWorkItemRequestContext(
          get(),
          getGitHubSourceTarget(get(), repo, options?.sourceContext),
          repoId ?? repoPath,
          repoPath,
          options?.sourceContext
        )
        const issue =
          requestContext.target.kind === 'environment'
            ? await callRuntimeRpc(
                { kind: 'environment', environmentId: requestContext.target.environmentId },
                'github.issue',
                {
                  repo: requestContext.target.runtimeRepoId,
                  number,
                  ownerRepo: options?.ownerRepo
                },
                { timeoutMs: 30_000, background: options?.background === true }
              )
            : await window.api.gh.issue({
                repoPath,
                repoId,
                number,
                ...hostedReviewOwnerIpcArgs(options),
                sourceContext: options?.sourceContext,
                ownerRepo: options?.ownerRepo
              })
        if (isRetired()) {
          return get().issueCache[cacheKey]?.data ?? null
        }
        // An edit confirmed while this read was out is newer than its answer.
        const current = get().issueCache[cacheKey]?.data
        if (current && current !== shownBeforeRead && confirmedIssueEdits.has(current)) {
          return current
        }
        if (issue === null && options?.background === true) {
          // Retain the last shown issue without refreshing fetchedAt so explicit reads still revalidate.
          const existing = get().issueCache[cacheKey]?.data ?? null
          if (existing !== null) {
            return existing
          }
        }
        set((s) => ({
          issueCache: withBoundedCacheEntry(s.issueCache, cacheKey, {
            data: issue,
            fetchedAt: Date.now()
          })
        }))
        return issue
      } catch (err) {
        // A poll refused for a stopped WSL distro keeps the issue it last showed.
        if (isWslDistroNotRunningRefusal(err) || isRetired()) {
          return get().issueCache[cacheKey]?.data ?? null
        }
        console.error('Failed to fetch issue:', err)
        const current = get().issueCache[cacheKey]?.data
        if (
          current &&
          (options?.background === true ||
            (current !== shownBeforeRead && confirmedIssueEdits.has(current)))
        ) {
          return current
        }
        set((s) => ({
          issueCache: withBoundedCacheEntry(s.issueCache, cacheKey, {
            data: null,
            fetchedAt: Date.now()
          })
        }))
        return null
      } finally {
        if (!isRetired()) {
          inflightIssueRequests.delete(cacheKey)
        }
      }
    })()

    inflightIssueRequests.set(cacheKey, request)
    return request
  }
})
