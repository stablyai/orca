import { readAppRuntimeStatuses } from '@/store/slices/runtime-status/views/app-runtime-status-binding'
import {
  capturePRCheckContract,
  type PRCheckContract
} from '@/lib/source-control/checks/pr-check-observation-contract'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { AppState, AppStoreGet, AppStoreSet } from '../../types'
import type { RuntimeFocusSettings } from '#shared/github/cache/github-cache-key'
import type { GitHubSlice } from '../github-slice-contract'
import type { Repo } from '#shared/repository/repo-types'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { CacheEntry, GitHubPRFallbackSource } from '../cache/cache-model'
import {
  withDirectPRRefreshSettlement,
  type PRRefreshStateClearToken
} from '../refresh/pr-refresh-state'

import type {
  GitHubPRRefreshCandidate,
  PRRefreshOutcome,
  PRSnapshotReply
} from '#shared/github/pull-requests/refresh/pull-request-refresh-types'
import {
  normalizeGitHubPRForBranchOutcome,
  githubPRTransportFailureOutcome
} from '#shared/github/pull-requests/refresh/pull-request-for-branch-outcome'
import { isPRRevalidationOnly } from '#shared/github/pull-requests/refresh/pull-request-refresh-types'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { callRuntimeRpc } from '../../../runtime/rpc/calls/runtime-rpc-call'
import { inflightPRRequests, prRequestGenerations } from '../requests/request-coordination'
import { getRuntimeRepoTarget } from '../repositories/repository-routing'
import { isWslHostOffForForge, withForgeHostOffSkip } from '../repositories/wsl-host-off-forge'
import {
  cachedPRCandidateFields,
  prReadRpcOptions,
  refetchPRByBranch
} from './pr-refresh-cached-candidate-fields'
import { lookupPRForBranchOverIpc } from './pr-for-branch-ipc-fallback'
import { setGitHubPRResultCaches, shouldPreserveExistingPRForFallbackMiss } from './pr-result-cache'
import { findWorktreeById, isStaleExactLinkedPRLookup } from '../refresh/worktree-refresh'
import { getWorktreeGitHubPRUrl } from '#shared/worktree/github-linked-item-url'
import {
  shouldClearBranchMismatchedLinkedOpenPR,
  shouldClearDivergedLinkedMergedPR
} from '#shared/github/pull-requests/refresh/linked-pr-staleness'
import {
  captureLinkedReviewClearScope,
  clearLinkedReview,
  type LinkedReviewClearScope
} from './linked-review-clear'

type PullRequestLookup = {
  set: AppStoreSet
  get: AppStoreGet
  repoPath: string
  branch: string
  options: Parameters<GitHubSlice['fetchPRForBranch']>[2]
  repo: Repo | undefined
  repoId: string | undefined
  requestSettings: RuntimeFocusSettings
  requestTarget: RuntimeClientTarget
  cacheKey: string
  cached: CacheEntry<PRInfo> | undefined
  linkedPRNumber: number | null
  fallbackPRNumber: number | null
  fallbackPRSource: GitHubPRFallbackSource | null
  generation: number
  requestStartedAt: number
  requestStartedHostedReviewEntry: AppState['hostedReviewCache'][string] | undefined
  requestStartedPRRefreshToken: PRRefreshStateClearToken | null
}

type RuntimeRepo = NonNullable<ReturnType<typeof getRuntimeRepoTarget>>

/** The workspace's commit and linked PR when the lookup started. */
type LookupStart = { headOid: string | null; linkedPRUrl: string | undefined }

function runtimeLookupParams(lookup: PullRequestLookup, start: LookupStart, repo: string) {
  const { branch, options, linkedPRNumber, fallbackPRNumber, fallbackPRSource } = lookup
  const userRefresh = options?.userRefresh === true
  return {
    repo,
    branch,
    linkedPRNumber,
    ...(start.linkedPRUrl ? { linkedPRUrl: start.linkedPRUrl } : {}),
    currentHeadOid: start.headOid,
    ...(options?.reason ? { reason: options.reason } : {}),
    ...(options?.reason === 'swr' ? { acceptRevalidationOnly: true } : {}),
    ...(options?.reason === 'swr' && !userRefresh && options.selected === true
      ? { selected: true }
      : {}),
    ...(userRefresh ? { userRefresh: true } : {}),
    // As the IPC path: only a manual read may start the host's stopped WSL distro.
    ...((options?.reason ?? 'manual') === 'manual' ? { wakeWslDistro: true } : {}),
    ...(fallbackPRNumber !== null
      ? { fallbackPRNumber, acceptMergedFallbackPR: fallbackPRSource !== null }
      : {})
  }
}

function localLookupCandidate(
  lookup: PullRequestLookup,
  start: LookupStart
): GitHubPRRefreshCandidate {
  const { repo, options } = lookup
  return {
    repoId: lookup.repoId ?? '',
    repoPath: lookup.repoPath,
    repoKind: repo?.kind ?? 'git',
    branch: lookup.branch,
    cacheKey: lookup.cacheKey,
    worktreeId: options?.worktreeId,
    currentHeadOid: start.headOid,
    linkedPRNumber: lookup.linkedPRNumber,
    ...(start.linkedPRUrl ? { linkedPRUrl: start.linkedPRUrl } : {}),
    fallbackPRNumber: lookup.fallbackPRNumber,
    fallbackPRSource: lookup.fallbackPRSource,
    connectionId: repo?.connectionId ?? null,
    executionHostId: repo?.executionHostId ?? null,
    isSelected: options?.worktreeId === lookup.get().activeWorktreeId,
    ...cachedPRCandidateFields(lookup.cached)
  }
}

async function askForPR(
  lookup: PullRequestLookup,
  start: LookupStart,
  runtimeRepo: RuntimeRepo | null,
  checkContract: PRCheckContract
): Promise<PRSnapshotReply> {
  const { options } = lookup
  let reply: PRSnapshotReply | PRInfo | null
  if (runtimeRepo) {
    reply = await callRuntimeRpc<PRSnapshotReply | PRInfo | null>(
      runtimeRepo.target,
      'github.prForBranch',
      runtimeLookupParams(lookup, start, runtimeRepo.repo.id),
      { ...prReadRpcOptions(options), ...checkContract.sourceRpcOptions }
    )
  } else {
    const candidate = localLookupCandidate(lookup, start)
    const reason = options?.reason ?? 'manual'
    const requestOptions = options?.userRefresh === true ? { userRefresh: true } : {}
    reply = window.api.gh.refreshPRNow
      ? await window.api.gh.refreshPRNow({ candidate, reason, ...requestOptions })
      : await lookupPRForBranchOverIpc(candidate, reason, {
          ...requestOptions,
          repoOwnerExecutionHostId: options?.repoOwnerExecutionHostId
        })
  }
  // Why: a reply without data leaves the shown PR as it is; queued work delivers the newer one.
  return isPRRevalidationOnly(reply) ? reply : normalizeGitHubPRForBranchOutcome(reply)
}

/** Caches the answer; `stale` when the user unlinked the PR while it was looked up. */
function cacheLookedUpPR(
  lookup: PullRequestLookup,
  start: LookupStart,
  outcome: Exclude<PRRefreshOutcome, { kind: 'upstream-error' }>,
  checkContract: PRCheckContract,
  overlayChecks: boolean
): { stale: boolean; acceptedPR: PRInfo | null } {
  const { repo, options, cacheKey, linkedPRNumber } = lookup
  const executionHostId = repo ? getRepoExecutionHostId(repo) : undefined
  let stale = false
  let acceptedPR: PRInfo | null = null
  lookup.set((s) => {
    // Why: unlinking a PR mid exact-linked-PR-lookup must stop the older result from restoring the manual link UI.
    if (isStaleExactLinkedPRLookup(s, options?.worktreeId, linkedPRNumber, executionHostId)) {
      stale = true
      return s
    }
    const updates = setGitHubPRResultCaches(s, {
      prCacheKey: cacheKey,
      repoPath: lookup.repoPath,
      branch: lookup.branch,
      settings: lookup.requestSettings,
      repoId: lookup.repoId,
      connectionId: repo?.connectionId,
      executionHostId: repo?.executionHostId,
      hasRepoOwner: repo !== undefined,
      pr: outcome.kind === 'found' ? outcome.pr : null,
      checkContract,
      overlayChecks,
      fetchedAt: outcome.fetchedAt,
      rejectedPRUrls: outcome.kind === 'no-pr' ? outcome.rejectedPRUrls : undefined,
      fetchedHeadOid: start.headOid,
      worktreeId: options?.worktreeId,
      linkedPRNumber,
      fallbackPRNumber: lookup.fallbackPRNumber,
      fallbackPRSource: lookup.fallbackPRSource,
      requestStartedAt: lookup.requestStartedAt,
      requestStartedEntry: lookup.requestStartedHostedReviewEntry
    })
    acceptedPR = (updates.prCache ?? s.prCache)[cacheKey]?.data ?? null
    return updates.prCache || updates.hostedReviewCache ? updates : s
  })
  return { stale, acceptedPR }
}

/** Unlinks a PR the workspace has moved on from: merged and diverged, or open for another branch. */
function clearOutdatedLink(
  lookup: PullRequestLookup,
  clearScope: LinkedReviewClearScope | undefined,
  requestHeadOid: string | null,
  pr: PRInfo | null
): void {
  const { get, repo, repoId, branch, options, linkedPRNumber } = lookup
  if (!clearScope || !options || linkedPRNumber === null) {
    return
  }
  const executionHostId = repo ? getRepoExecutionHostId(repo) : undefined
  const worktree = findWorktreeById(get(), clearScope.workspace.id, executionHostId)
  if (!worktree) {
    return
  }
  const link = { linkedPRNumber, branch, requestHeadOid }
  if (shouldClearDivergedLinkedMergedPR({ pr, linkedPRNumber, requestHeadOid })) {
    clearLinkedReview(get, clearScope, link, 'diverged')
  }
  const pushTargetBranch = worktree.pushTarget?.branchName ?? null
  if (shouldClearBranchMismatchedLinkedOpenPR({ pr, ...link, pushTargetBranch })) {
    clearLinkedReview(get, clearScope, link, 'branch-mismatch', true)
    // Re-resolve by branch now so Checks recover this refresh instead of serving the stale linked PR.
    refetchPRByBranch(get(), lookup.repoPath, branch, options, { repoId, executionHostId })
  }
}

export async function startPullRequestLookup(lookup: PullRequestLookup): Promise<PRInfo | null> {
  const { set, get, repo, options, cacheKey, cached, linkedPRNumber, generation } = lookup
  const executionHostId = repo ? getRepoExecutionHostId(repo) : undefined
  const isNewestLookup = (): boolean => prRequestGenerations.get(cacheKey) === generation
  try {
    const runtimeRepo = getRuntimeRepoTarget(get(), lookup, lookup.requestTarget)
    if (runtimeRepo && isWslHostOffForForge(get(), runtimeRepo.target.environmentId)) {
      if (isNewestLookup()) {
        set((s) => withForgeHostOffSkip(s.prRefreshStates, cacheKey))
      }
      return cached?.data ?? null
    }
    const checkContract = capturePRCheckContract(
      readAppRuntimeStatuses,
      runtimeRepo?.target ?? { kind: 'local' }
    )
    const worktree = options?.worktreeId
      ? findWorktreeById(get(), options.worktreeId, executionHostId)
      : null
    const clearScope =
      linkedPRNumber != null
        ? captureLinkedReviewClearScope(get(), options?.worktreeId, repo)
        : undefined
    const start: LookupStart = {
      headOid: worktree?.head ?? null,
      linkedPRUrl:
        worktree?.linkedPR === linkedPRNumber
          ? getWorktreeGitHubPRUrl(worktree, linkedPRNumber)
          : undefined
    }

    let replyLost = false
    const outcome = await askForPR(lookup, start, runtimeRepo, checkContract).catch(() => {
      replyLost = true
      return githubPRTransportFailureOutcome()
    })
    if (!checkContract.sourceCurrent() || options?.signal?.aborted) {
      return cached?.data ?? null
    }
    const inflight = inflightPRRequests.get(cacheKey)
    if (isNewestLookup() && inflight?.generation === generation) {
      inflight.outcome = outcome
    }
    if (isPRRevalidationOnly(outcome)) {
      return get().prCache[cacheKey]?.data ?? null
    }

    // RPC and lost IPC replies get no coordinator settlement; a lost reply is reported only to the click that asked, so polls stay silent.
    const reportsFailure = replyLost ? options?.userRefresh === true : runtimeRepo !== null
    if (isNewestLookup() && (outcome.kind !== 'upstream-error' || reportsFailure)) {
      set((s) => withDirectPRRefreshSettlement(s, cacheKey, outcome, lookup.requestStartedAt))
    }
    if (outcome.kind === 'upstream-error') {
      return cached?.data ?? null
    }

    const pr = outcome.kind === 'found' ? outcome.pr : null
    let acceptedPR: PRInfo | null = null
    if (isNewestLookup()) {
      const stored = cacheLookedUpPR(lookup, start, outcome, checkContract, !runtimeRepo)
      if (stored.stale) {
        return null
      }
      acceptedPR = stored.acceptedPR
      clearOutdatedLink(lookup, clearScope, start.headOid, pr)
    }
    const currentPR = get().prCache[cacheKey]?.data
    const keepsCurrentPR = shouldPreserveExistingPRForFallbackMiss({
      currentPR,
      nextPR: pr,
      state: get(),
      worktreeId: options?.worktreeId,
      executionHostId,
      linkedPRNumber,
      rejectedPRUrls: outcome.kind === 'no-pr' ? outcome.rejectedPRUrls : undefined
    })
    return keepsCurrentPR ? (currentPR ?? null) : acceptedPR
  } catch (err) {
    console.error('Failed to fetch PR:', err)
    return null
  } finally {
    if (inflightPRRequests.get(cacheKey)?.generation === generation) {
      inflightPRRequests.delete(cacheKey)
      if (isNewestLookup()) {
        prRequestGenerations.delete(cacheKey)
      }
    }
    if (lookup.requestStartedPRRefreshToken) {
      get().expireGitHubPRRefreshState(cacheKey, lookup.requestStartedPRRefreshToken)
    }
  }
}
