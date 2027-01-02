import { readAppRuntimeStatuses } from '@/store/slices/runtime-status/views/app-runtime-status-binding'
import { capturePRCheckContract } from '@/lib/source-control/checks/pr-check-observation-contract'
import type { AppState, AppStoreGet, AppStoreSet } from '../../types'
import type { GitHubSlice } from '../github-slice-contract'
import type { PRCheckDetail, PRCheckRunDetails } from '#shared/github/checks/check-types'
import { callRuntimeRpc } from '../../../runtime/rpc/calls/runtime-rpc-call'
import { withGitHubCheckDetailsTimeout } from '@/runtime/repository-github/github-check-details-timeout'
import { normalizeCheckRunDetails } from '@/lib/source-control/checks/check-run-details-normalization'
import { syncPRChecksStatus } from './github-checks'
import { checkRunDetailsReadError } from './check-run-details-read-error'
import { isWslDistroNotRunningRefusal } from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { findRepoForGitHubOwner } from '../repositories/repository-routing'
import { hostedReviewOwnerIpcArgs } from '../../slices/hosted-review/hosted-review-cache-state'
import {
  getPRChecksCacheTtl,
  prChecksCacheSuffix,
  sourceScopedRepoCacheKey
} from '../cache/cache-identity'
import { isFresh, withBoundedCacheEntry } from '../cache/cache-policy'
import {
  inflightChecksRequests,
  nextProviderRequestId,
  ownsInflightRequest,
  type InflightChecks
} from '../requests/request-coordination'
import {
  getGitHubRepoSourceSettings,
  getGitHubSourceTarget,
  getGitHubWorkItemRequestContext
} from '../work-items/work-item-routing'

type PRChecksRead = {
  repoPath: string
  repoId: string | undefined
  prNumber: number
  headSha: string | undefined
  prRepo: Parameters<GitHubSlice['fetchPRChecks']>[4]
  options: Parameters<GitHubSlice['fetchPRChecks']>[5]
  noCache: boolean
  userRefresh: boolean
}

/** Asks the host that owns the repo for the PR's checks. */
function requestPRChecks(
  target: ReturnType<typeof getGitHubWorkItemRequestContext>['target'],
  { repoPath, repoId, prNumber, headSha, prRepo, options, noCache, userRefresh }: PRChecksRead
): Promise<PRCheckDetail[]> {
  return target.kind === 'environment'
    ? callRuntimeRpc(
        { kind: 'environment', environmentId: target.environmentId },
        'github.prChecks',
        {
          repo: target.runtimeRepoId,
          prNumber,
          headSha,
          prRepo: prRepo ?? null,
          noCache,
          ...(userRefresh ? { userRefresh: true } : {}),
          // A timer tick is budgeted background work the host paces by its own cadence.
          ...(options?.background && !noCache ? { reason: 'swr' } : {}),
          // Refresh or a check action may start the host's stopped WSL distro; polls never.
          ...(options?.wakeWslDistro ? { wakeWslDistro: true } : {})
        },
        { timeoutMs: 30_000 }
      )
    : window.api.gh.prChecks({
        repoPath,
        repoId,
        prNumber,
        headSha,
        prRepo: prRepo ?? null,
        noCache,
        ...hostedReviewOwnerIpcArgs(options),
        sourceContext: options?.sourceContext,
        ...(userRefresh ? { userRefresh: true } : {})
      })
}

/** Whether a running read promises less than the caller asked for, so it cannot answer them. */
function isWeakerChecksRead(
  running: InflightChecks,
  asked: { force: boolean; noCache: boolean; wakeWslDistro: boolean | undefined }
): boolean {
  return (
    (asked.force && !running.force) ||
    (asked.noCache && !running.noCache) ||
    (asked.wakeWslDistro === true && !running.wakeWslDistro)
  )
}

export const createCheckActions = (
  set: AppStoreSet,
  get: AppStoreGet
): Pick<GitHubSlice, 'fetchPRChecks' | 'fetchPRCheckDetails'> => ({
  fetchPRChecks: async (
    repoPath,
    prNumber,
    branch,
    headSha,
    prRepo,
    options
  ): Promise<PRCheckDetail[]> => {
    const repo = findRepoForGitHubOwner(
      get(),
      options?.repoId,
      repoPath,
      options?.repoOwnerExecutionHostId
    )
    const repoId = options?.repoId ?? repo?.id
    const checkContract = capturePRCheckContract(
      readAppRuntimeStatuses,
      getGitHubSourceTarget(get(), repo, options?.sourceContext)
    )
    const requestSettings = getGitHubRepoSourceSettings(get(), repo, options?.sourceContext)
    const cacheKeyFor = (suffix: string): string =>
      sourceScopedRepoCacheKey({
        repoPath,
        repoId,
        suffix,
        settings: requestSettings,
        connectionId: repo?.connectionId,
        executionHostId: repo?.executionHostId,
        sourceContext: options?.sourceContext,
        hasRepoOwner: repo !== undefined
      })
    const cacheKey = cacheKeyFor(prChecksCacheSuffix(prNumber, prRepo, headSha))
    const legacyCacheKey = headSha ? cacheKeyFor(prChecksCacheSuffix(prNumber, prRepo)) : cacheKey
    const inflightKey = cacheKey
    const cached = get().checksCache[cacheKey] ?? get().checksCache[legacyCacheKey]
    const userRefresh = options?.userRefresh === true
    const force = Boolean(options?.force) || userRefresh
    const noCache = force || Boolean(options?.noCache)
    const syncLegacyChecks = (checks: PRCheckDetail[], observedHead: string | undefined) =>
      !checkContract.complete && checkContract.current()
        ? syncPRChecksStatus({
            state: get(),
            repoPath,
            repoId,
            branch,
            checks,
            headSha: observedHead,
            prRepo,
            settings: requestSettings,
            connectionId: repo?.connectionId,
            executionHostId: repo?.executionHostId,
            hasRepoOwner: repo !== undefined
          })
        : null
    const existingInflight = !userRefresh ? inflightChecksRequests.get(inflightKey) : undefined
    if (
      !force &&
      !noCache &&
      !existingInflight &&
      isFresh(cached, getPRChecksCacheTtl(cached)) &&
      (!headSha || cached.headSha === headSha)
    ) {
      const cachedChecks = cached.data ?? []
      const prStatusUpdate = syncLegacyChecks(cachedChecks, cached.headSha)
      if (prStatusUpdate) {
        set(prStatusUpdate)
      }
      return cachedChecks
    }

    const recoverChecks = (err: unknown): PRCheckDetail[] => {
      if (options?.throwOnError) {
        throw err
      }
      // A poll refused for a stopped WSL distro is expected; the cached checks below stand.
      if (!isWslDistroNotRunningRefusal(err)) {
        console.error('Failed to fetch PR checks:', err)
      }
      const latestCached = get().checksCache[cacheKey] ?? get().checksCache[legacyCacheKey]
      return latestCached?.data && (!headSha || latestCached.headSha === headSha)
        ? latestCached.data
        : []
    }

    let waitedForUpgrade = false
    // An explicit refresh is neither answered by nor kept waiting on a read begun before it.
    while (!userRefresh) {
      const inflightRequest = inflightChecksRequests.get(inflightKey)
      if (!inflightRequest) {
        break
      }
      const asked = { force, noCache, wakeWslDistro: options?.wakeWslDistro }
      if (!isWeakerChecksRead(inflightRequest, asked)) {
        return inflightRequest.promise.catch(recoverChecks)
      }
      // Wait once for weaker requests so upgrades coalesce without starvation from repeated weak callers.
      if (waitedForUpgrade) {
        break
      }
      waitedForUpgrade = true
      await inflightRequest.promise.catch(() => {})
    }

    const requestId = nextProviderRequestId()
    const requestStartedAt = Date.now()
    const replaced = inflightChecksRequests.get(inflightKey)
    let reply: Promise<PRCheckDetail[]> | undefined
    let inflight: InflightChecks | undefined
    const request = (async () => {
      const requestContext = getGitHubWorkItemRequestContext(
        get(),
        getGitHubSourceTarget(get(), repo, options?.sourceContext),
        repoId ?? repoPath,
        repoPath,
        options?.sourceContext
      )
      reply = requestPRChecks(requestContext.target, {
        repoPath,
        repoId,
        prNumber,
        headSha,
        prRepo,
        options,
        noCache,
        userRefresh
      })
      // If this read fails, the read it replaced still lands its answer, which is newer than the cache.
      const checks = await reply.catch(async (err: unknown) => {
        if (!replaced?.reply) {
          throw err
        }
        return replaced.reply.catch(() => {
          throw err
        })
      })
      // Bounded waits and explicit refreshes overlap older reads; only the current key owner may write caches/derived PR state, preserving newer run evidence.
      if (!ownsInflightRequest(inflightChecksRequests, inflightKey, requestId)) {
        // Its callers show the owner's answer, so a late superseded reply cannot repaint older checks.
        await inflightChecksRequests.get(inflightKey)?.promise.catch(() => {})
        const latest = get().checksCache[cacheKey]
        return latest?.data && latest.fetchedAt >= requestStartedAt
          ? latest.data
          : inflight?.retired
            ? []
            : checks
      }
      set((s) => {
        const nextState: Partial<AppState> = {
          checksCache: withBoundedCacheEntry(s.checksCache, cacheKey, {
            data: checks,
            fetchedAt: Date.now(),
            headSha
          })
        }

        const prStatusUpdate = syncLegacyChecks(checks, headSha)
        return { ...nextState, ...prStatusUpdate }
      })
      return checks
    })().finally(() => {
      if (ownsInflightRequest(inflightChecksRequests, inflightKey, requestId)) {
        inflightChecksRequests.delete(inflightKey)
      }
    })

    inflight = {
      promise: request,
      reply,
      requestId,
      force,
      noCache,
      wakeWslDistro: Boolean(options?.wakeWslDistro)
    }
    inflightChecksRequests.set(inflightKey, inflight)
    return request.catch(recoverChecks)
  },

  fetchPRCheckDetails: async (repoPath, args, options): Promise<PRCheckRunDetails | null> => {
    try {
      const repo = findRepoForGitHubOwner(
        get(),
        options?.repoId,
        repoPath,
        options?.repoOwnerExecutionHostId
      )
      const repoId = options?.repoId ?? repo?.id
      const requestContext = getGitHubWorkItemRequestContext(
        get(),
        getGitHubSourceTarget(get(), repo, options?.sourceContext),
        repoId ?? repoPath,
        repoPath,
        options?.sourceContext
      )
      const requestTarget = requestContext.target
      const rawDetails =
        requestTarget.kind === 'environment'
          ? await withGitHubCheckDetailsTimeout((signal) =>
              callRuntimeRpc(
                { kind: 'environment', environmentId: requestTarget.environmentId },
                'github.prCheckDetails',
                {
                  repo: requestTarget.runtimeRepoId,
                  checkRunId: args.checkRunId,
                  workflowRunId: args.workflowRunId,
                  checkName: args.checkName,
                  url: args.url,
                  prRepo: args.prRepo ?? null,
                  ...(options?.wakeWslDistro ? { wakeWslDistro: true } : {})
                },
                { timeoutMs: 30_000, signal }
              )
            )
          : await withGitHubCheckDetailsTimeout(() =>
              window.api.gh.prCheckDetails({
                repoPath,
                repoId,
                checkRunId: args.checkRunId,
                workflowRunId: args.workflowRunId,
                checkName: args.checkName,
                url: args.url,
                prRepo: args.prRepo ?? null,
                ...hostedReviewOwnerIpcArgs(options),
                sourceContext: options?.sourceContext,
                ...(options?.wakeWslDistro ? { wakeWslDistro: true } : {})
              })
            )
      return normalizeCheckRunDetails(rawDetails)
    } catch (error) {
      throw checkRunDetailsReadError(error)
    }
  }
})
