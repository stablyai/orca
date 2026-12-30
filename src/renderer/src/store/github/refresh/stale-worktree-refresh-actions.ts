import type { AppStoreGet } from '../../types'
import type { GitHubSlice } from '../github-slice-contract'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { getWorktreeGitHubIssueRepository } from '../../../../../shared/worktree/github-issue-repository'
import { rightSidebarShowsPullRequestData } from '@/store/slices/right-sidebar/right-sidebar-visibility'
import { issueCacheKey } from '../cache/cache-identity'
import { CACHE_TTL } from '../cache/cache-policy'
import { settingsForGitHubRepoOwner } from '../work-items/work-item-routing'
import { buildPRRefreshCandidate, findWorktreeReviewOwner } from './worktree-refresh'
import {
  selectDrawsNewWorktreeCards,
  selectDrawsWorktreeCardV2
} from '@/store/appearance/worktree-card-style'

export const createStaleWorktreeRefreshActions = (
  get: AppStoreGet
): Pick<GitHubSlice, 'refreshGitHubForWorktreeIfStale'> => ({
  // Why: activation is the strongest freshness signal; route through the coordinator to keep coalescing/rate-limit guards.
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
    const shouldRefreshPR =
      state.groupBy === 'pr-status' ||
      (selectDrawsNewWorktreeCards(state) && !selectDrawsWorktreeCardV2(state)
        ? cardProps.includes('status')
        : cardProps.includes('pr') || cardProps.some((property: string) => property === 'ci')) ||
      rightSidebarShowsPullRequestData(state)

    if (!worktree.isBare && branch) {
      if (shouldRefreshPR) {
        get().enqueueGitHubPRRefresh(worktreeId, 'active', 80)
      } else if (
        trigger === 'agent-completion' &&
        worktree.linkedPR == null &&
        !buildPRRefreshCandidate(state, worktree, undefined, repo)?.cachedHasPR
      ) {
        // Stats count a PR once found; `swr` finds it without re-reading a fresh "no PR" answer.
        get().enqueueGitHubPRRefresh(worktreeId, 'swr')
      }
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
