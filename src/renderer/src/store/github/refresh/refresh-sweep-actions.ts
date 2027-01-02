import type { AppState, AppStoreGet, AppStoreSet } from '../../types'
import type { GitHubSlice } from '../github-slice-contract'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { getWorktreeGitHubIssueRepository } from '#shared/worktree/github-issue-repository'
import { buildPRRefreshCandidate, findWorktreeReviewOwner } from './worktree-refresh'
import { issueCacheKey } from '../cache/cache-identity'
import { evictStaleEntries } from '../cache/cache-policy'
import { pruneExpiredPRRefreshStates } from './pr-refresh-state'
import { pruneExpiredPRRefreshStartedEntries } from '../pull-requests/pr-result-cache'
import { settingsForGitHubRepoOwner } from '../work-items/work-item-routing'

function expireCommentsCache(cache: AppState['commentsCache']): AppState['commentsCache'] {
  const bounded = evictStaleEntries(cache)
  let next: AppState['commentsCache'] | null = null
  for (const [key, entry] of Object.entries(bounded)) {
    if (entry.fetchedAt === 0) {
      continue
    }
    next ??= { ...bounded }
    next[key] = { ...entry, fetchedAt: 0 }
  }
  return next ?? bounded
}

export const createRefreshSweepActions = (
  set: AppStoreSet,
  get: AppStoreGet
): Pick<GitHubSlice, 'refreshAllGitHub' | 'refreshGitHubForWorktree'> => ({
  refreshAllGitHub: () => {
    pruneExpiredPRRefreshStartedEntries()
    // Mark comments cache stale; evict excess entries to bound long-session growth.
    set((s) => {
      const next = {
        commentsCache: expireCommentsCache(s.commentsCache),
        prCache: evictStaleEntries(s.prCache),
        issueCache: evictStaleEntries(s.issueCache),
        checksCache: evictStaleEntries(s.checksCache),
        workItemsCache: evictStaleEntries(s.workItemsCache),
        projectViewCache: evictStaleEntries(s.projectViewCache),
        prRefreshStates: pruneExpiredPRRefreshStates(s.prRefreshStates)
      }
      // Unchanged eviction returns input maps; return s too so window-resume sweeps do not wake every subscriber.
      return next.commentsCache === s.commentsCache &&
        next.prCache === s.prCache &&
        next.issueCache === s.issueCache &&
        next.checksCache === s.checksCache &&
        next.workItemsCache === s.workItemsCache &&
        next.projectViewCache === s.projectViewCache &&
        next.prRefreshStates === s.prRefreshStates
        ? s
        : next
    })

    // Why: don't prune prRequestGenerations here — deleting a live generation makes its response look stale.
    // Each surface that shows a linked issue refreshes it on reveal; no catalog-wide issue reads here.
  },

  refreshGitHubForWorktree: (worktreeId, executionHostId) => {
    const state = get()
    const owner = findWorktreeReviewOwner(state, worktreeId, executionHostId)
    if (!owner) {
      return
    }
    const { worktree, repo } = owner
    const candidate = buildPRRefreshCandidate(state, worktree, undefined, repo)
    if (!candidate) {
      return
    }
    const ownerHostId = getRepoExecutionHostId(candidate)

    const branch = candidate.branch
    const ownerSettings = settingsForGitHubRepoOwner(state.settings, repo)
    const ownerRepo = getWorktreeGitHubIssueRepository(worktree)
    const prKey = candidate.cacheKey
    const issueKey = worktree.linkedIssue
      ? issueCacheKey({
          repoPath: repo.path,
          repoId: repo.id,
          issueNumber: worktree.linkedIssue,
          settings: ownerSettings,
          connectionId: repo.connectionId,
          executionHostId: repo.executionHostId,
          hasRepoOwner: true,
          ownerRepo
        })
      : ''

    set((s) => {
      const updates: Partial<AppState> = {}
      if (s.prCache[prKey]) {
        updates.prCache = { ...s.prCache, [prKey]: { ...s.prCache[prKey], fetchedAt: 0 } }
      }
      if (issueKey && s.issueCache[issueKey]) {
        updates.issueCache = {
          ...s.issueCache,
          [issueKey]: { ...s.issueCache[issueKey], fetchedAt: 0 }
        }
      }
      return updates
    })

    if (!worktree.isBare && branch) {
      get().enqueueGitHubPRRefresh(worktreeId, 'post-push', 100, ownerHostId)
    }
    if ((state.worktreeCardProperties ?? []).includes('issue') && worktree.linkedIssue) {
      void get().fetchIssue(repo.path, worktree.linkedIssue, {
        repoId: repo.id,
        repoOwnerExecutionHostId: ownerHostId,
        ownerRepo
      })
    }
  }
})
