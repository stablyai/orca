import type { AppStoreGet } from '../../types'
import type { GitHubSlice } from '../github-slice-contract'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { getWorktreeGitHubIssueRepository } from '../../../../../shared/worktree/github-issue-repository'
import { rightSidebarShowsPullRequestData } from '@/store/slices/right-sidebar/right-sidebar-visibility'
import { issueCacheKey } from '../cache/cache-identity'
import { CACHE_TTL } from '../cache/cache-policy'
import { settingsForGitHubRepoOwner } from '../work-items/work-item-routing'
import { findWorktreeReviewOwner } from './worktree-refresh'
import {
  selectDrawsNewWorktreeCards,
  selectDrawsWorktreeCardV2
} from '@/store/appearance/worktree-card-style'

export const createStaleWorktreeRefreshActions = (
  get: AppStoreGet
): Pick<GitHubSlice, 'refreshGitHubForWorktreeIfStale'> => ({
  refreshGitHubForWorktreeIfStale: (worktreeId, trigger = 'activation') => {
    const state = get()
    const owner = findWorktreeReviewOwner(state, worktreeId)
    if (!owner) {
      return
    }
    const { worktree, repo } = owner

    const now = Date.now()
    const branch = worktree.branch.replace(/^refs\/heads\//, '')
    const cardProps = state.worktreeCardProperties ?? []
    // Completion can discover a new PR for stats even when no PR UI is visible.
    const shouldRefreshPR =
      trigger === 'agent-completion' ||
      state.groupBy === 'pr-status' ||
      (selectDrawsNewWorktreeCards(state) && !selectDrawsWorktreeCardV2(state)
        ? cardProps.includes('status')
        : cardProps.includes('pr') || cardProps.some((property: string) => property === 'ci')) ||
      rightSidebarShowsPullRequestData(state)

    if (shouldRefreshPR && !worktree.isBare && branch) {
      get().enqueueGitHubPRRefresh(worktreeId, 'active', 80)
    }

    if ((state.worktreeCardProperties ?? []).includes('issue') && worktree.linkedIssue) {
      const ownerRepo = getWorktreeGitHubIssueRepository(worktree)
      const ownerSettings = settingsForGitHubRepoOwner(state.settings, repo)
      const issueKey = issueCacheKey({
        repoPath: repo.path,
        repoId: repo.id,
        issueNumber: worktree.linkedIssue,
        settings: ownerSettings,
        connectionId: repo.connectionId,
        executionHostId: repo.executionHostId,
        hasRepoOwner: true,
        ownerRepo
      })
      const issueEntry = state.issueCache[issueKey]
      if (!issueEntry || now - issueEntry.fetchedAt >= CACHE_TTL) {
        void get().fetchIssue(repo.path, worktree.linkedIssue, {
          repoId: repo.id,
          repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
          ownerRepo
        })
      }
    }
  }
})
