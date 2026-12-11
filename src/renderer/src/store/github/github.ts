import { createGitHubSourceCollections } from './sources/source-collections-sync'
import { createGitHubTaskRecordCache } from './task-records/task-record-cache'
import type { StateCreator } from 'zustand'
import type { AppState } from '../types'
import type { GitHubSlice } from './github-slice-contract'
import type { GitHubLazyActionsImpl } from './github-lazy-actions-impl'
import {
  ACTIVE_PR_REFRESH_STATUSES,
  getEffectiveGitHubPRRefreshState,
  isExpiredActivePRRefreshState
} from './refresh/pr-refresh-state'
import { evictStaleEntries } from './cache/cache-policy'
import { deletePRRefreshStartedEntry } from './pull-requests/pr-result-cache'
import { persistGitHubCacheChanges } from './cache/cache-persistence'
import { createWorkItemFetchActions } from './work-items/work-item-fetch-actions'
import { createWorkItemMutationActions } from './work-items/work-item-mutation-actions'
import { createPullRequestActions } from './pull-requests/pull-request-actions'
import { createStaleWorktreeRefreshActions } from './refresh/stale-worktree-refresh-actions'
import { createRefreshRoutingActions } from './refresh/refresh-routing-actions'
import { createRefreshEventActions } from './refresh/refresh-event-actions'
import { createRefreshSweepActions } from './refresh/refresh-sweep-actions'

export const createGitHubSlice: StateCreator<AppState, [], [], GitHubSlice> = (set, get, store) => {
  let loaded: GitHubLazyActionsImpl | null = null
  let pending: Promise<GitHubLazyActionsImpl> | null = null
  const load = (): Promise<GitHubLazyActionsImpl> => {
    if (loaded) {
      return Promise.resolve(loaded)
    }
    pending ??= import('./github-lazy-actions-impl').then(({ createGitHubLazyActionsImpl }) => {
      loaded = createGitHubLazyActionsImpl(set, get)
      return loaded
    })
    return pending
  }

  return {
    githubTaskCache: createGitHubTaskRecordCache(store),
    githubSourceCollections: createGitHubSourceCollections(store),
    prCache: {},
    issueCache: {},
    checksCache: {},
    commentsCache: {},
    reviewThreadResolutionsInFlight: {},
    prRefreshSequences: {},
    prRefreshStates: {},
    prVisibleRefreshGeneration: 0,
    visibleReviewWorktreeIds: [],
    visibleReviewCardWorktreeIds: [],
    visibleItemPageReviewWorktreeIds: [],
    workItemsCache: {},
    workItemsInvalidationNonce: 0,
    projectViewCache: {},

    getEffectiveGitHubPRRefreshState: (cacheKey, now) =>
      getEffectiveGitHubPRRefreshState(get().prRefreshStates, cacheKey, now),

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

    ...createPullRequestActions(set, get),
    ...createWorkItemFetchActions(set, get),
    ...createStaleWorktreeRefreshActions(get),
    ...createRefreshRoutingActions(set, get),
    ...createRefreshEventActions(set, get),
    ...createRefreshSweepActions(set, get),
    ...createWorkItemMutationActions(set, get),

    fetchProjectViewTable: async (sourceTarget, args, options) =>
      (await load()).fetchProjectViewTable(sourceTarget, args, options),
    updateProjectFieldValue: async (cacheKey, rowId, fieldId, value) =>
      (await load()).updateProjectFieldValue(cacheKey, rowId, fieldId, value),
    clearProjectFieldValue: async (cacheKey, rowId, fieldId) =>
      (await load()).clearProjectFieldValue(cacheKey, rowId, fieldId),
    patchProjectIssueOrPr: async (cacheKey, rowId, updates) =>
      (await load()).patchProjectIssueOrPr(cacheKey, rowId, updates),
    patchProjectRowIssueType: async (cacheKey, rowId, issueType) =>
      (await load()).patchProjectRowIssueType(cacheKey, rowId, issueType),
    patchProjectRowContent: (cacheKey, rowId, patch) => {
      loaded?.patchProjectRowContent(cacheKey, rowId, patch)
    },
    fetchWorkItemsAcrossRepos: async (repos, perRepoLimit, displayLimit, query, options) =>
      (await load()).fetchWorkItemsAcrossRepos(repos, perRepoLimit, displayLimit, query, options),
    fetchWorkItemsNextPage: async (repos, perRepoLimit, displayLimit, query, page, options) =>
      (await load()).fetchWorkItemsNextPage(
        repos,
        perRepoLimit,
        displayLimit,
        query,
        page,
        options
      ),
    prefetchWorkItems: (repoId, repoPath, limit, query, options) => {
      void load().then((impl) => impl.prefetchWorkItems(repoId, repoPath, limit, query, options))
    },
    countWorkItemsAcrossRepos: async (repos, query, perRepoLimit, options) =>
      (await load()).countWorkItemsAcrossRepos(repos, query, perRepoLimit, options),
    fetchIssue: async (repoPath, number, options) =>
      (await load()).fetchIssue(repoPath, number, options),
    fetchPRChecks: async (repoPath, prNumber, branch, headSha, prRepo, options) =>
      (await load()).fetchPRChecks(repoPath, prNumber, branch, headSha, prRepo, options),
    fetchPRCheckDetails: async (repoPath, args, options) =>
      (await load()).fetchPRCheckDetails(repoPath, args, options),
    fetchPRComments: async (repoPath, prNumber, options) =>
      (await load()).fetchPRComments(repoPath, prNumber, options),
    readPRComments: async (repoPath, prNumber, options) =>
      (await load()).readPRComments(repoPath, prNumber, options),
    addPRConversationComment: async (repoPath, prNumber, body, options) =>
      (await load()).addPRConversationComment(repoPath, prNumber, body, options),
    addPRReviewCommentReply: async (repoPath, prNumber, commentId, body, options) =>
      (await load()).addPRReviewCommentReply(repoPath, prNumber, commentId, body, options),
    setPRCommentReaction: async (
      repoPath,
      prNumber,
      reactionSubjectId,
      content,
      reacted,
      options
    ) =>
      (await load()).setPRCommentReaction(
        repoPath,
        prNumber,
        reactionSubjectId,
        content,
        reacted,
        options
      ),
    resolveReviewThread: async (repoPath, prNumber, threadId, resolve, options) =>
      (await load()).resolveReviewThread(repoPath, prNumber, threadId, resolve, options),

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
  }
}
