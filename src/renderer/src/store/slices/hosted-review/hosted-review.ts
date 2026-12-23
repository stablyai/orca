import type { StateCreator } from 'zustand'
import type {
  CreateHostedReviewResult,
  CreateStackedHostedReviewResult,
  HostedReviewCreationEligibility,
  HostedReviewCreationEligibilityArgs,
  HostedReviewInfo
} from '../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { AppState } from '../../types'
import { deferAsyncActions } from '../../lazy-async-slice-actions'
import { nextLookupGeneration } from './refresh/lookup-generation-sequence'
import {
  getHostedReviewCacheKey,
  linkedReviewHintKey,
  type LinkedReviewHints
} from './hosted-review-cache-identity'
import {
  findHostedReviewRepoForFetch,
  hasNewerHostedReviewCacheEntry,
  hostedReviewOwnerIpcArgs,
  hostedReviewCallerSettlement,
  hostedReviewBranchLookupArgs,
  isFreshHostedReview,
  requestHostedReviewForBranch,
  isStaleMergedGitHubReviewForHead,
  hostedReviewRepoOwnerTarget,
  shouldRefetchForLinkedHint,
  shouldRefetchGitHubScopedResultForNoHint,
  withCreationEligibilityTimeout,
  withHostedReviewCacheEntry,
  type CreateHostedReviewStoreInput,
  type CreateStackedHostedReviewStoreInput,
  type HostedReviewCacheEntry,
  type HostedReviewFetchOptions
} from './hosted-review-cache-state'
import { clearHostedReviewConflictingPrCache } from './hosted-review-pr-cache'
import {
  canJoinHostedReviewFlight,
  hostedReviewRequestKey,
  hostedReviewRequestGenerations,
  inflightHostedReviewRequests,
  queueHostedReviewRevalidation,
  registerInflightHostedReviewRequest,
  guardedHostedReviewRequestGenerations
} from './hosted-review-request-state'

import { requiresBitbucketBranchRead } from './bitbucket-cache-ownership'
import { captureBitbucketLinkRead } from './bitbucket-link-read'

export type HostedReviewSlice = {
  hostedReviewCache: Record<string, HostedReviewCacheEntry<HostedReviewInfo>>
  getHostedReviewCreationEligibility: (
    args: HostedReviewCreationEligibilityArgs
  ) => Promise<HostedReviewCreationEligibility>
  createHostedReview: (
    repoPath: string,
    input: CreateHostedReviewStoreInput
  ) => Promise<CreateHostedReviewResult>
  createStackedHostedReview: (
    repoPath: string,
    input: CreateStackedHostedReviewStoreInput
  ) => Promise<CreateStackedHostedReviewResult>
  fetchHostedReviewForBranch: (
    repoPath: string,
    branch: string,
    options?: HostedReviewFetchOptions & LinkedReviewHints
  ) => Promise<HostedReviewInfo | null>
}

export const createHostedReviewSlice: StateCreator<AppState, [], [], HostedReviewSlice> = (
  set,
  get
) => ({
  hostedReviewCache: {},

  getHostedReviewCreationEligibility: async (args) => {
    const repo = findHostedReviewRepoForFetch(get().repos, args.repoPath, args)
    const target = hostedReviewRepoOwnerTarget(repo)
    if (target.kind === 'environment') {
      const { repoOwnerExecutionHostId: _ownerHostId, ...requestArgs } = args
      const { repoPath: _repoPath, worktreePath, ...runtimeArgs } = requestArgs
      void _repoPath
      return callRuntimeRpc<HostedReviewCreationEligibility>(
        target,
        'hostedReview.getCreationEligibility',
        {
          repo: repo?.id ?? args.repoPath,
          ...(worktreePath ? { worktree: `path:${worktreePath}` } : {}),
          ...runtimeArgs
        },
        { timeoutMs: 30_000 }
      )
    }
    return withCreationEligibilityTimeout(
      window.api.hostedReview.getCreationEligibility({
        ...args,
        repoId: repo?.id ?? args.repoId,
        connectionId: repo?.connectionId ?? null
      })
    )
  },

  // User-triggered PR creation loads its runtime capability checks on first use.
  ...deferAsyncActions(
    () => import('./hosted-review-creation').then((m) => m.createHostedReviewCreation(get)),
    ['createHostedReview', 'createStackedHostedReview']
  ),

  fetchHostedReviewForBranch: async (
    repoPath,
    branch,
    options
  ): Promise<HostedReviewInfo | null> => {
    if (options?.taskFolderRoute) {
      const { target, worktreeId } = options.taskFolderRoute
      // Task members can be path-only. Use their host's review cache, never a same-path repo on another host.
      const args = {
        ...hostedReviewBranchLookupArgs(branch, options),
        taskFolderWorktreeId: worktreeId
      }
      const { review } = await requestHostedReviewForBranch(
        target,
        { repo: repoPath, ...args },
        { repoPath, ...args }
      )
      return review
    }
    const repo = findHostedReviewRepoForFetch(get().repos, repoPath, options)
    if (repo === null) {
      return null
    }
    const target = hostedReviewRepoOwnerTarget(repo)
    const cacheKey =
      options?.exactReviewKey ??
      getHostedReviewCacheKey(
        repoPath,
        branch,
        // Why settings: a known repo keys by its own host; only an unknown repo's key keeps today's scope.
        get().settings,
        options?.repoId ?? repo?.id,
        repo?.connectionId,
        repo?.executionHostId,
        repo !== undefined
      )
    const cached = get().hostedReviewCache[cacheKey]
    const hintKey = linkedReviewHintKey(options)
    const requestKey = hostedReviewRequestKey(cacheKey, hintKey, options?.expectedReview)
    const requestGenerations = options?.expectedReview
      ? guardedHostedReviewRequestGenerations
      : hostedReviewRequestGenerations
    const linkedRefetch = shouldRefetchForLinkedHint(cached, hintKey)
    const scopedResultRefetch =
      shouldRefetchGitHubScopedResultForNoHint(cached, hintKey) ||
      requiresBitbucketBranchRead(cached, hintKey)
    const staleMergedHeadRefetch = isStaleMergedGitHubReviewForHead(cached, options?.currentHeadOid)
    const needsRefetch = linkedRefetch || scopedResultRefetch || staleMergedHeadRefetch
    if (!options?.userRefresh && !options?.force && !needsRefetch && isFreshHostedReview(cached)) {
      return cached.data
    }

    const bitbucketLinksCurrent = captureBitbucketLinkRead(get(), repo, branch)
    const bitbucketRead =
      cached?.data?.provider === 'bitbucket' ||
      options?.expectedReview?.provider === 'bitbucket' ||
      options?.linkedBitbucketPR != null
    const currentHeadOid = options?.currentHeadOid ?? null
    const inflightRequest = inflightHostedReviewRequests.get(requestKey)
    const settleForCaller = hostedReviewCallerSettlement(
      () => get().hostedReviewCache[cacheKey],
      options
    )
    const startRequest = (): Promise<HostedReviewInfo | null> => {
      const generation = nextLookupGeneration()
      const requestStartedAt = Date.now()
      requestGenerations.set(cacheKey, generation)
      if (options?.exactReviewKey && cached) {
        set((state) => ({
          hostedReviewCache: {
            ...state.hostedReviewCache,
            [cacheKey]: { ...cached, stale: true }
          }
        }))
      }
      const requestStartedEntry = get().hostedReviewCache[cacheKey]
      const request = (async () => {
        try {
          const args = hostedReviewBranchLookupArgs(branch, options)
          const { review, readOutcome } = await requestHostedReviewForBranch(
            target,
            {
              repo: repo?.id ?? options?.repoId ?? repoPath,
              repoPath,
              ...args,
              // The user's Refresh may start the host's stopped WSL distro; a poll never does (E9).
              ...(options?.wakeWslDistro ? { wakeWslDistro: true } : {})
            },
            { repoPath, ...hostedReviewOwnerIpcArgs(options), ...args },
            options?.background,
            options?.expectedReview
              ? {
                  expected: options.expectedReview,
                  isCurrent: () =>
                    requestGenerations.get(cacheKey) === generation &&
                    (options.expectedReview?.provider !== 'bitbucket' ||
                      bitbucketLinksCurrent(get())) &&
                    !hasNewerHostedReviewCacheEntry(
                      get().hostedReviewCache,
                      cacheKey,
                      requestStartedAt,
                      requestStartedEntry,
                      { hintKey, expectedReview: options?.expectedReview }
                    )
                }
              : undefined
          )
          if (requestGenerations.get(cacheKey) === generation) {
            set((state) => {
              if (
                ((bitbucketRead || review?.provider === 'bitbucket') &&
                  !bitbucketLinksCurrent(state)) ||
                hasNewerHostedReviewCacheEntry(
                  state.hostedReviewCache,
                  cacheKey,
                  requestStartedAt,
                  requestStartedEntry,
                  { hintKey, expectedReview: options?.expectedReview }
                )
              ) {
                return state
              }
              const currentPRCache = state.prCache ?? {}
              const prCache = options?.exactReviewKey
                ? currentPRCache
                : clearHostedReviewConflictingPrCache({
                    cache: currentPRCache,
                    review,
                    repoPath,
                    repoId: options?.repoId ?? repo?.id,
                    branch,
                    settings: get().settings,
                    repo
                  })
              return {
                ...(prCache === currentPRCache ? {} : { prCache }),
                hostedReviewCache: withHostedReviewCacheEntry(state.hostedReviewCache, cacheKey, {
                  data: review,
                  fetchedAt: Date.now(),
                  linkedReviewHintKey: hintKey,
                  // Cache hits, fallbacks and older hosts' bare replies keep the newest one already seen.
                  providerReadGeneration:
                    readOutcome === 'provider'
                      ? generation
                      : state.hostedReviewCache[cacheKey]?.providerReadGeneration,
                  // Why: fallback PR hints come from this branch's PR cache; preserve that provenance separately from request identity.
                  ...(review?.provider === 'github' &&
                  options?.linkedGitHubPR == null &&
                  options?.linkedGitLabMR == null &&
                  options?.linkedBitbucketPR == null &&
                  options?.linkedAzureDevOpsPR == null &&
                  options?.linkedGiteaPR == null
                    ? { branchLookupGitHubPRNumber: review.number }
                    : {})
                })
              }
            })
          }
          return review
        } catch (error) {
          // Transient timeout/rate-limit/git failures are not definitive misses: preserve last review and retry next visible poll instead of hiding for TTL.
          // A stopped WSL distro's refusal (E9) also lands here; it is logged too, and the review kept.
          console.error('Failed to fetch hosted review:', error)
          throw error
        } finally {
          const activeRequest = inflightHostedReviewRequests.get(requestKey)
          if (activeRequest?.generation === generation) {
            inflightHostedReviewRequests.delete(requestKey)
            if (requestGenerations.get(cacheKey) === generation) {
              requestGenerations.delete(cacheKey)
            }
          }
        }
      })()

      registerInflightHostedReviewRequest(requestKey, {
        promise: request,
        options,
        currentHeadOid,
        generation,
        startedAt: requestStartedAt,
        bitbucketLinksCurrent: () => bitbucketLinksCurrent(get())
      })
      return request
    }

    if (
      !options?.userRefresh &&
      !options?.force &&
      !needsRefetch &&
      options?.staleWhileRevalidate &&
      cached !== undefined &&
      cached.data !== null
    ) {
      // Render cached PR metadata during quiet quota-bound refreshes.
      queueHostedReviewRevalidation(requestKey, startRequest, inflightRequest)
      return cached.data
    }

    if (inflightRequest && canJoinHostedReviewFlight(inflightRequest, options)) {
      return settleForCaller(inflightRequest.promise)
    }

    return settleForCaller(startRequest())
  }
})
