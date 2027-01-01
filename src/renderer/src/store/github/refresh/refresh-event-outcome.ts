import { readAppRuntimeStatuses } from '@/store/slices/runtime-status/views/app-runtime-status-binding'
import { capturePRCheckContract } from '@/lib/source-control/checks/pr-check-observation-contract'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { GitHubPRRefreshAlias } from '#shared/github/pull-requests/refresh/pull-request-refresh-types'
import {
  shouldClearBranchMismatchedLinkedOpenPR,
  shouldClearDivergedLinkedMergedPR
} from '#shared/github/pull-requests/refresh/linked-pr-staleness'
import type { LinkedReviewClearScope } from '../pull-requests/linked-review-clear'
import {
  applyGitHubPRResultToCaches,
  deletePRRefreshStartedEntry,
  prRefreshStartedEntryKey
} from '../pull-requests/pr-result-cache'
import { getRefreshAliasExecutionHostId } from '../repositories/repository-routing'
import {
  prRefreshStartedHostedReviewEntries,
  prRefreshStartedLinkedReviewScopes
} from '../requests/request-coordination'
import type {
  LinkedPRClear,
  PRRefreshEventDraft,
  PRRefreshOutcomeEvent
} from './refresh-event-draft'
import { buildWorktreeLookupIndex, isStaleExactLinkedPRLookup } from './worktree-refresh'

/** The workspace's link to clear when the pull request found is no longer the work it has checked out. */
function linkedPRClearFor(
  pr: PRInfo,
  alias: GitHubPRRefreshAlias,
  scope: LinkedReviewClearScope
): LinkedPRClear | null {
  const linkedPRNumber = alias.linkedPRNumber ?? null
  if (linkedPRNumber === null) {
    return null
  }
  const requestHeadOid = alias.currentHeadOid ?? null
  const clear = { scope, linkedPRNumber, branch: alias.branch, requestHeadOid }
  if (shouldClearDivergedLinkedMergedPR({ pr, linkedPRNumber, requestHeadOid })) {
    return { kind: 'diverged', ...clear }
  }
  const pushTargetBranch = scope.workspace.pushTarget?.branchName ?? null
  return shouldClearBranchMismatchedLinkedOpenPR({
    pr,
    linkedPRNumber,
    branch: alias.branch,
    requestHeadOid,
    pushTargetBranch
  })
    ? { kind: 'branch-mismatch', ...clear }
    : null
}

/** A request ended with an answer or an error: stores it for the alias, unless the alias moved on meanwhile. */
export function applyRefreshOutcome(
  draft: PRRefreshEventDraft,
  event: PRRefreshOutcomeEvent,
  alias: GitHubPRRefreshAlias,
  previousSequence: number
): void {
  const { outcome } = event
  const { state } = draft
  const executionHostId = getRefreshAliasExecutionHostId(alias)
  const started = prRefreshStartedHostedReviewEntries.get(
    prRefreshStartedEntryKey(event.sequence, alias.cacheKey)
  )
  const contract =
    started?.checkContract ?? capturePRCheckContract(readAppRuntimeStatuses, { kind: 'local' })
  const requestScope = prRefreshStartedLinkedReviewScopes.get(alias.cacheKey)
  deletePRRefreshStartedEntry(event.sequence, alias.cacheKey)
  if (previousSequence !== event.sequence) {
    deletePRRefreshStartedEntry(previousSequence, alias.cacheKey)
  }
  delete draft.prRefreshStates[alias.cacheKey]
  if (outcome.kind === 'upstream-error') {
    draft.prRefreshStates[alias.cacheKey] = {
      status: 'error',
      reason: event.reason,
      updatedAt: Date.now(),
      message: outcome.message,
      errorType: outcome.errorType,
      nextAutoRetryAt: outcome.nextAutoRetryAt,
      retryDisabledUntil: outcome.retryDisabledUntil
    }
    return
  }
  if (!contract.sourceCurrent()) {
    return
  }
  // Why: one outcome fans out to many aliases; build one lazy index instead of rescanning worktrees per alias.
  const worktreeLookupIndex =
    alias.worktreeId && alias.linkedPRNumber != null
      ? (draft.worktreeLookupIndex ??= buildWorktreeLookupIndex(state))
      : undefined
  // Why: a queued refresh finishing after the user unlinks an exact PR must not restore the manual-link UI.
  if (
    isStaleExactLinkedPRLookup(
      state,
      alias.worktreeId,
      alias.linkedPRNumber,
      executionHostId,
      worktreeLookupIndex
    )
  ) {
    return
  }
  // Why: only the sequence-gate winner owns metadata side effects; late outcomes must not unlink a newer PR.
  if (
    outcome.kind === 'found' &&
    alias.worktreeId &&
    requestScope?.sequence === event.sequence &&
    requestScope.scope.workspace.id === alias.worktreeId
  ) {
    const clear = linkedPRClearFor(outcome.pr, alias, requestScope.scope)
    if (clear) {
      draft.linkedPRClears.push(clear)
    }
  }
  const nextCaches = applyGitHubPRResultToCaches({
    prCache: draft.prCache,
    hostedReviewCache: draft.hostedReviewCache,
    prCacheKey: alias.cacheKey,
    repoPath: alias.repoPath,
    branch: alias.branch,
    settings: state.settings,
    repoId: alias.repoId,
    connectionId: alias.connectionId,
    executionHostId,
    hasRepoOwner: true,
    pr: outcome.kind === 'found' ? outcome.pr : null,
    checkContract: contract,
    checksProof: started?.checkContract !== undefined,
    overlayChecks: true,
    fetchedAt: outcome.fetchedAt,
    rejectedPRUrls: outcome.kind === 'no-pr' ? outcome.rejectedPRUrls : undefined,
    fetchedHeadOid: alias.currentHeadOid,
    state,
    worktreeId: alias.worktreeId,
    linkedPRNumber: alias.linkedPRNumber,
    fallbackPRNumber: alias.fallbackPRNumber,
    fallbackPRSource: alias.fallbackPRSource,
    requestStartedAt: event.requestStartedAt,
    requestStartedEntry: started?.entry
  })
  draft.prCache = nextCaches.prCache
  draft.hostedReviewCache = nextCaches.hostedReviewCache
}
