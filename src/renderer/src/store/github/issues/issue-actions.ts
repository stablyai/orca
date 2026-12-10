import { allowAutomaticTrackerReadsForHost } from '../../../../../shared/source-control/hosted-review/review-refresh-policy'
import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type { GitHubSlice } from '../github-slice-contract'
import type { IssueInfo } from '../../../../../shared/github/pull-requests/pull-request-types'
import { isWslDistroNotRunningRefusal } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { callRuntimeRpc } from '../../../runtime/rpc/calls/runtime-rpc-call'
import { issueCacheSuffix, sourceScopedRepoCacheKey } from '../cache/cache-identity'
import { isFresh, withBoundedCacheEntry } from '../cache/cache-policy'
import { inflightIssueRequests } from '../requests/request-coordination'
import { findRepoForGitHubOwner } from '../repositories/repository-routing'
import {
  getGitHubRepoSourceSettings,
  getGitHubSourceTarget,
  getGitHubWorkItemRequestContext
} from '../work-items/work-item-routing'

export const createIssueActions = (
  set: Parameters<StateCreator<AppState>>[0],
  get: Parameters<StateCreator<AppState>>[1]
): Pick<GitHubSlice, 'fetchIssue'> => ({
  fetchIssue: async (repoPath, number, options) => {
    const repo = findRepoForGitHubOwner(get(), options?.repoId, repoPath)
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
    const target = getGitHubSourceTarget(get(), repo, options?.sourceContext)
    if (
      options?.background === true &&
      !allowAutomaticTrackerReadsForHost(
        get().settings,
        target.kind === 'environment' ? target.environmentId : null
      )
    ) {
      return cached?.data ?? null
    }
    if (isFresh(cached)) {
      return cached.data
    }

    const requestKey = options?.background ? `${cacheKey}\0background` : cacheKey
    const inflightRequest = inflightIssueRequests.get(requestKey)
    if (inflightRequest) {
      return inflightRequest
    }

    const request = (async () => {
      try {
        const requestContext = getGitHubWorkItemRequestContext(
          get(),
          target,
          repoId ?? repoPath,
          repoPath,
          options?.sourceContext
        )
        const issue =
          requestContext.target.kind === 'environment'
            ? await callRuntimeRpc<IssueInfo | null>(
                { kind: 'environment', environmentId: requestContext.target.environmentId },
                'github.issue',
                {
                  repo: requestContext.target.runtimeRepoId,
                  number,
                  ownerRepo: options?.ownerRepo,
                  ...(options?.background === true ? { background: true } : {})
                },
                { timeoutMs: 30_000, background: options?.background === true }
              )
            : await window.api.gh.issue({
                repoPath,
                repoId,
                number,
                sourceContext: options?.sourceContext,
                ownerRepo: options?.ownerRepo,
                ...(options?.background === true ? { background: true } : {})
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
        inflightIssueRequests.delete(requestKey)
      }
    })()

    inflightIssueRequests.set(requestKey, request)
    return request
  }
})
