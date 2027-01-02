import { readAppRuntimeStatuses } from '@/store/slices/runtime-status/views/app-runtime-status-binding'
import { capturePRCheckContract } from '@/lib/source-control/checks/pr-check-observation-contract'
import type { GitHubPRRefreshAlias } from '#shared/github/pull-requests/refresh/pull-request-refresh-types'
import type { AppState } from '../../types'
import { getHostedReviewCacheKey } from '../../slices/hosted-review/hosted-review-cache-identity'
import { captureLinkedReviewClearScope } from '../pull-requests/linked-review-clear'
import {
  deletePRRefreshStartedEntry,
  setPRRefreshStartedEntry
} from '../pull-requests/pr-result-cache'
import { getGitHubRepoLookupIndex } from '../repositories/github-repo-lookup-index'
import { getRefreshAliasExecutionHostId } from '../repositories/repository-routing'
import type { PRRefreshEventDraft, PRRefreshStatusEvent } from './refresh-event-draft'

/** Remembers what the request started from, so its outcome can tell whether anything moved meanwhile. */
function rememberRequestStart(
  state: AppState,
  event: PRRefreshStatusEvent,
  alias: GitHubPRRefreshAlias
): void {
  const executionHostId = getRefreshAliasExecutionHostId(alias)
  const hostedReviewCacheKey = getHostedReviewCacheKey(
    alias.repoPath,
    alias.branch,
    state.settings,
    alias.repoId,
    alias.connectionId,
    executionHostId,
    true
  )
  setPRRefreshStartedEntry(
    event.sequence,
    alias.cacheKey,
    state.hostedReviewCache[hostedReviewCacheKey],
    alias.linkedPRNumber != null
      ? captureLinkedReviewClearScope(
          state,
          alias.worktreeId,
          getGitHubRepoLookupIndex(state.repos).findOnHost(
            executionHostId,
            alias.repoId,
            alias.repoPath
          )
        )
      : undefined,
    capturePRCheckContract(readAppRuntimeStatuses, { kind: 'local' })
  )
}

/** A request was queued, started, paused or skipped: shows that on the alias. */
export function applyRefreshStatus(
  draft: PRRefreshEventDraft,
  event: PRRefreshStatusEvent,
  alias: GitHubPRRefreshAlias,
  previousSequence: number
): void {
  if (previousSequence !== event.sequence) {
    deletePRRefreshStartedEntry(previousSequence, alias.cacheKey)
  }
  if (event.status === 'in-flight' && event.requestStartedAt !== undefined) {
    rememberRequestStart(draft.state, event, alias)
  } else {
    // Why: pause/skip can follow an in-flight broadcast with no outcome; drop the stale request-start snapshot.
    deletePRRefreshStartedEntry(event.sequence, alias.cacheKey)
  }
  // Why: delete-then-set re-orders this key last so capRecordByInsertionOrder evicts idle, not active, keys.
  delete draft.prRefreshStates[alias.cacheKey]
  const isPaused = event.status === 'paused'
  draft.prRefreshStates[alias.cacheKey] = {
    status: event.status,
    reason: event.reason,
    updatedAt: Date.now(),
    pausedUntil: event.pausedUntil,
    skippedReason: event.skippedReason,
    // Why: paused = rate-limit gate; map pausedUntil into the schedule to show auto-retry and disable manual Retry.
    nextAutoRetryAt: isPaused ? event.pausedUntil : undefined,
    retryDisabledUntil: isPaused ? event.pausedUntil : undefined
  }
}
