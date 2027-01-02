import { createGitHubSourceCollections } from './sources/source-collections-sync'
import { createGitHubTaskRecordCache } from './task-records/task-record-cache'
import { createStore, type StateCreator } from 'zustand'
import type { AppState } from '../types'
import type { GitHubSlice } from './github-slice-contract'
import {
  ACTIVE_PR_REFRESH_STATUSES,
  getEffectiveGitHubPRRefreshState,
  isExpiredActivePRRefreshState
} from './refresh/pr-refresh-state'
import { getPRRefreshOwnerRuntimeEnvironmentId } from './repositories/repository-routing'
import { isWslHostOffForForge } from './repositories/wsl-host-off-forge'
import { evictStaleEntries } from './cache/cache-policy'
import { deletePRRefreshStartedEntry } from './pull-requests/pr-result-cache'
import { persistGitHubCacheChanges } from './cache/cache-persistence'
import { createProjectRowContentAction } from './projects/project-row-content'
import { createWorkItemFetchActions } from './work-items/work-item-fetch-actions'
import { createWorkItemPrefetchAction } from './work-items/work-item-prefetch-action'
import { createCommentCachePatchAction } from './comments/comment-cache-patch-action'
import { deferAsyncActions } from '../lazy-async-slice-actions'
import { gitHubAsyncActionFallbacks } from './github-async-action-fallbacks'
import { createWorkItemMutationActions } from './work-items/work-item-mutation-actions'
import { createStaleWorktreeRefreshActions } from './refresh/stale-worktree-refresh-actions'
import { createRefreshRoutingActions } from './refresh/refresh-routing-actions'
import { createRefreshEventActions } from './refresh/refresh-event-actions'
import { createRefreshSweepActions } from './refresh/refresh-sweep-actions'

export const createGitHubSlice: StateCreator<AppState, [], [], GitHubSlice> = (
  set,
  get,
  store
) => ({
  githubTaskCache: createGitHubTaskRecordCache(store),
  githubSourceCollections: createGitHubSourceCollections(store),
  prCache: {},
  issueCache: {},
  checksCache: {},
  commentsCache: {},
  uncachedPostedPRComments: {},
  reviewThreadResolutionsInFlight: {},
  prRefreshSequences: {},
  prRefreshStates: {},
  prVisibleRefreshGeneration: 0,
  reviewVisibility: createStore(() => ({ cards: [], reported: [] })),
  visibleItemPageReviewWorktreeIds: [],
  workItemsCache: {},
  workItemsInvalidationNonce: 0,
  projectViewCache: {},

  getEffectiveGitHubPRRefreshState: (cacheKey, now) => {
    const refresh = getEffectiveGitHubPRRefreshState(get().prRefreshStates, cacheKey, now)
    // Why: the note outlives the stop; it is only true while the host is still off.
    return refresh?.skippedReason === 'host-off' &&
      !isWslHostOffForForge(get(), getPRRefreshOwnerRuntimeEnvironmentId({ cacheKey }) ?? '')
      ? undefined
      : refresh
  },

  expireGitHubPRRefreshState: (cacheKey, token, now = Date.now()) => {
    const currentState = get()
    const currentRefreshState = currentState.prRefreshStates[cacheKey]
    if (
      !currentRefreshState ||
      !ACTIVE_PR_REFRESH_STATUSES.has(currentRefreshState.status) ||
      !isExpiredActivePRRefreshState(currentRefreshState, now) ||
      (currentState.prRefreshSequences[cacheKey] ?? 0) !== token.sequence ||
      currentRefreshState.status !== token.status ||
      currentRefreshState.updatedAt !== token.updatedAt
    ) {
      return
    }
    set((s) => {
      const state = s.prRefreshStates[cacheKey]
      if (
        !state ||
        !ACTIVE_PR_REFRESH_STATUSES.has(state.status) ||
        !isExpiredActivePRRefreshState(state, now) ||
        (s.prRefreshSequences[cacheKey] ?? 0) !== token.sequence ||
        state.status !== token.status ||
        state.updatedAt !== token.updatedAt
      ) {
        return s
      }
      const nextStates = { ...s.prRefreshStates }
      delete nextStates[cacheKey]
      deletePRRefreshStartedEntry(token.sequence, cacheKey)
      return { prRefreshStates: nextStates }
    })
  },

  ...createProjectRowContentAction(set, get),
  ...createWorkItemFetchActions(set, get),
  ...createWorkItemPrefetchAction(get),
  ...createCommentCachePatchAction(set, get),
  ...deferAsyncActions(
    () => import('./github-async-actions').then((m) => m.createGitHubAsyncActions(set, get)),
    [
      'fetchProjectViewTable',
      'updateProjectFieldValue',
      'clearProjectFieldValue',
      'patchProjectIssueOrPr',
      'patchProjectRowIssueType',
      'fetchWorkItemsAcrossRepos',
      'fetchWorkItemsNextPage',
      'countWorkItemsAcrossRepos',
      'fetchPRForBranch',
      'fetchIssue',
      'fetchPRChecks',
      'fetchPRCheckDetails',
      'readPRComments',
      'fetchPRComments',
      'addPRReviewCommentReply',
      'setPRCommentReaction',
      'addPRConversationComment',
      'resolveReviewThread'
    ],
    gitHubAsyncActionFallbacks
  ),
  ...createStaleWorktreeRefreshActions(get),
  ...createRefreshRoutingActions(set, get),
  ...createRefreshEventActions(set, get),
  ...createRefreshSweepActions(set, get),
  ...createWorkItemMutationActions(set, get),

  initGitHubCache: async () => {
    let persisted: Awaited<ReturnType<typeof window.api.cache.getGitHub>> | null = null
    try {
      persisted = await window.api.cache.getGitHub()
    } catch (err) {
      console.error('Failed to load GitHub cache from disk:', err)
    }
    // Why after the read: an earlier write would replace main's copy with a partial cache.
    // Before hydrating, so main also drops entries hydration evicts.
    persistGitHubCacheChanges(store)
    if (persisted) {
      set({
        prCache: evictStaleEntries(persisted.pr || {}),
        issueCache: evictStaleEntries(persisted.issue || {})
      })
    }
  }
})
