import type { AppStoreGet, AppStoreSet } from '../../types'
import type { GitHubSlice } from '../github-slice-contract'
import { isWslDistroNotRunningRefusal } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { callRuntimeRpc } from '../../../runtime/rpc/calls/runtime-rpc-call'
import { issueCacheSuffix, sourceScopedRepoCacheKey } from '../cache/cache-identity'
import { isFresh, withBoundedCacheEntry } from '../cache/cache-policy'
import { inflightIssueRequests } from '../requests/request-coordination'
import { findRepoForGitHubOwner } from '../repositories/repository-routing'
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
    let repo: ReturnType<typeof findRepoForGitHubOwner>
    try {
      repo = findRepoForGitHubOwner(
        get(),
        options?.repoId,
        repoPath,
        options?.repoOwnerExecutionHostId
      )
    } catch (err) {
      // The owning host's registration can go away under a mounted card; its callers do not await.
      console.warn('Failed to fetch issue:', err)
      return null
    }
    const repoId = options?.repoId ?? repo?.id
    const requestSettings = getGitHubRepoSourceSettings(get(), repo, options?.sourceContext)
    const cacheKey = sourceScopedRepoCacheKey(
      repoPath,
      repoId,
      issueCacheSuffix(number, options?.ownerRepo),
      requestSettings,
      repo?.connectionId,
      repo?.executionHostId,
      options?.sourceContext,
      repo !== undefined
    )
    const cached = get().issueCache[cacheKey]
    if (isFresh(cached)) {
      return cached.data
    }

    const inflightRequest = inflightIssueRequests.get(cacheKey)
    if (inflightRequest) {
      return inflightRequest
    }

    const request = (async () => {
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
        if (isWslDistroNotRunningRefusal(err)) {
          return get().issueCache[cacheKey]?.data ?? null
        }
        console.error('Failed to fetch issue:', err)
        if (options?.background === true) {
          const existing = get().issueCache[cacheKey]?.data ?? null
          if (existing !== null) {
            return existing
          }
        }
        set((s) => ({
          issueCache: withBoundedCacheEntry(s.issueCache, cacheKey, {
            data: null,
            fetchedAt: Date.now()
          })
        }))
        return null
      } finally {
        inflightIssueRequests.delete(cacheKey)
      }
    })()

    inflightIssueRequests.set(cacheKey, request)
    return request
  }
})
