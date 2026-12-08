import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type { GitHubSlice } from '../github-slice-contract'
import type { Worktree } from '../../../../../shared/worktree/types'
import { getWorktreeGitHubIssueRepository } from '../../../../../shared/worktree/github-issue-repository'
import { rightSidebarShowsPullRequestData } from '@/components/right-sidebar/visibility/right-sidebar-visibility'
import { issueCacheKey } from '../cache/cache-identity'
import { CACHE_TTL } from '../cache/cache-policy'
import { settingsForGitHubRepoOwner } from '../work-items/work-item-routing'
import { selectWorktreesByRepo } from '../../workspaces/catalog/workspace-record-fields'
import {
  selectDrawsNewWorktreeCards,
  selectDrawsWorktreeCardV2
} from '@/store/appearance/worktree-card-style'
import { resolveWorkspaceGroupBy } from '../../../../../shared/workspace-view/workspace-view-options'

export const createStaleWorktreeRefreshActions = (
  get: Parameters<StateCreator<AppState>>[1]
): Pick<GitHubSlice, 'refreshGitHubForWorktreeIfStale'> => ({
  // Why: activation is the strongest freshness signal; route through the coordinator to keep coalescing/rate-limit guards.
  refreshGitHubForWorktreeIfStale: (worktreeId) => {
    const state = get()
    let worktree: Worktree | undefined
    for (const worktrees of Object.values(selectWorktreesByRepo(state))) {
      worktree = worktrees.find((w) => w.id === worktreeId)
      if (worktree) {
        break
      }
    }
    if (!worktree) {
      return
    }

    const repo = state.repos.find((r) => r.id === worktree.repoId)
    if (!repo) {
      return
    }

    const now = Date.now()
    const branch = worktree.branch.replace(/^refs\/heads\//, '')
    const cardProps = state.worktreeCardProperties ?? []
    const shouldRefreshPR =
      resolveWorkspaceGroupBy(state) === 'pr-status' ||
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
      const issueKey = issueCacheKey(
        repo.path,
        repo.id,
        worktree.linkedIssue,
        ownerSettings,
        repo.connectionId,
        repo.executionHostId,
        true,
        ownerRepo
      )
      const issueEntry = state.issueCache[issueKey]
      if (!issueEntry || now - issueEntry.fetchedAt >= CACHE_TTL) {
        void get().fetchIssue(repo.path, worktree.linkedIssue, { repoId: repo.id, ownerRepo })
      }
    }
  }
})
