import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import type { AppStoreGet, AppStoreSet } from '../../types'
import type { GitHubSlice } from '../github-slice-contract'
import type { GitHubPRRefreshCandidate } from '../../../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { bypassesGitHubPRRefreshFreshness } from './pr-refresh-state'
import {
  enqueueLocalGitHubPRRefresh,
  getPRRefreshRuntimeRepoTarget,
  shouldEnqueueLocalPRRefresh
} from '../repositories/repository-routing'
import {
  buildPRRefreshCandidate,
  findWorktreeReviewOwner,
  findWorktreeById
} from './worktree-refresh'
import { getVisibleHostedReviewWorkspaces } from '../../slices/hosted-review/refresh/visible-hosted-review-refresh-targets'
import {
  hasNonGitHubReview,
  shouldCoordinateVisibleGitHubReview
} from '../../slices/hosted-review/refresh/visible-hosted-review-refresh-ownership'

// Opening a workspace asks twice: once for its card, once for the Checks panel.
const REPEATED_OPEN_MS = 250
let lastOpened: { request: string; at: number } | null = null

function repeatsLastOpen(candidate: GitHubPRRefreshCandidate): boolean {
  const request = JSON.stringify(candidate)
  const at = performance.now()
  if (lastOpened?.request === request && at - lastOpened.at < REPEATED_OPEN_MS) {
    return true
  }
  lastOpened = { request, at }
  return false
}

function sameIds(a: readonly string[] | undefined, b: readonly string[]): boolean {
  return a?.length === b.length && b.every((id, index) => a[index] === id)
}

export const createRefreshRoutingActions = (
  set: AppStoreSet,
  get: AppStoreGet
): Pick<
  GitHubSlice,
  | 'enqueueGitHubPRRefresh'
  | 'reportVisibleGitHubPRRefreshCandidates'
  | 'bumpGitHubPRVisibleRefreshGeneration'
  | 'setVisibleReviewCardWorktreeIds'
  | 'setVisibleItemPageReviewWorktreeIds'
> => ({
  setVisibleReviewCardWorktreeIds: (ids) => {
    get().reviewVisibility.setState((s) => (sameIds(s.cards, ids) ? s : { cards: ids }))
  },
  setVisibleItemPageReviewWorktreeIds: (ids) => {
    set((s) =>
      sameIds(s.visibleItemPageReviewWorktreeIds, ids)
        ? s
        : { visibleItemPageReviewWorktreeIds: ids }
    )
  },
  enqueueGitHubPRRefresh: (worktreeId, reason, priority = 0, executionHostId) => {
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
    if (hasNonGitHubReview(state, worktree, candidate)) {
      return
    }
    if (reason === 'active' && repeatsLastOpen(candidate)) {
      return
    }
    if (getPRRefreshRuntimeRepoTarget(state, candidate)) {
      void get().fetchPRForBranch(candidate.repoPath, candidate.branch, {
        force: bypassesGitHubPRRefreshFreshness(reason),
        repoId: candidate.repoId,
        repoOwnerExecutionHostId: getRepoExecutionHostId(candidate),
        worktreeId: candidate.worktreeId,
        linkedPRNumber: candidate.linkedPRNumber ?? null,
        fallbackPRNumber: candidate.fallbackPRNumber ?? null,
        fallbackPRSource: candidate.fallbackPRSource ?? null,
        reason
      })
      return
    }
    if (!shouldEnqueueLocalPRRefresh(candidate)) {
      return
    }
    enqueueLocalGitHubPRRefresh({ candidate, reason, priority }, async () => {
      await get().fetchPRForBranch(candidate.repoPath, candidate.branch, {
        force: bypassesGitHubPRRefreshFreshness(reason),
        repoId: candidate.repoId,
        repoOwnerExecutionHostId: getRepoExecutionHostId(candidate),
        worktreeId: candidate.worktreeId,
        linkedPRNumber: candidate.linkedPRNumber ?? null,
        fallbackPRNumber: candidate.fallbackPRNumber ?? null,
        fallbackPRSource: candidate.fallbackPRSource ?? null,
        reason
      })
    })
  },

  reportVisibleGitHubPRRefreshCandidates: async (worktreeIds, generation) => {
    get().reviewVisibility.setState((s) =>
      sameIds(s.reported, worktreeIds) ? s : { reported: worktreeIds }
    )
    // Web uses the reported IDs above, but only desktop sends candidates to the local coordinator.
    if (isWebClientLocation()) {
      return
    }
    const state = get()
    const localCandidates: GitHubPRRefreshCandidate[] = []
    for (const { worktree, candidate } of getVisibleHostedReviewWorkspaces(state, {
      worktreeIds
    })) {
      if (
        findWorktreeById(state, worktree.id, getRepoExecutionHostId(candidate)) !== worktree ||
        !shouldCoordinateVisibleGitHubReview(state, worktree, candidate)
      ) {
        continue
      }
      if (getPRRefreshRuntimeRepoTarget(state, candidate)) {
        continue
      }
      if (shouldEnqueueLocalPRRefresh(candidate)) {
        localCandidates.push(candidate)
      }
    }
    const reportVisible = window.api.gh.reportVisiblePRRefreshCandidates
    if (reportVisible) {
      await reportVisible({ candidates: localCandidates, generation }).catch((err) => {
        console.warn('Failed to report visible PR refresh candidates:', err)
      })
    }
  },

  bumpGitHubPRVisibleRefreshGeneration: () => {
    set((s) => ({ prVisibleRefreshGeneration: s.prVisibleRefreshGeneration + 1 }))
  }
})
