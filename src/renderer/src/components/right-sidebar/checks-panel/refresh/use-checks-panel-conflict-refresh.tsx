import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { appStoreActions } from '@/store/actions'
import { useEffect } from 'react'
import { ENTRY_REFRESH_GRACE_MS } from './checks-entry-refresh'
import type { ChecksPanelGroups } from '../panel/panel-groups'

export function useChecksPanelConflictRefresh({
  workspace,
  panel,
  refreshState,
  review,
  eligibility
}: Pick<ChecksPanelGroups, 'workspace' | 'panel' | 'refreshState' | 'review' | 'eligibility'>) {
  const { activeWorktreeId, branch, repo } = workspace
  const { isPanelVisible } = panel
  const { conflictSummaryRefreshKeyRef, setConflictDetailsRefreshing } = refreshState
  const { fetchPRForBranch } = appStoreActions
  const { fallbackGitHubPRNumber, isFolder, linkedPR, pr, prCacheKey } = review
  const { isGitHubPRCacheTarget, prFetchedAt } = eligibility
  useEffect(() => {
    if (
      !isPanelVisible ||
      !repo ||
      isFolder ||
      !branch ||
      !isGitHubPRCacheTarget ||
      !pr ||
      pr.mergeable !== 'CONFLICTING' ||
      !activeWorktreeId
    ) {
      conflictSummaryRefreshKeyRef.current = null
      setConflictDetailsRefreshing(false)
      return
    }

    const refreshKey = `${prCacheKey}::${branch}::${pr.number}`
    if (conflictSummaryRefreshKeyRef.current === refreshKey) {
      return
    }
    if (prFetchedAt !== undefined && Date.now() - prFetchedAt <= ENTRY_REFRESH_GRACE_MS) {
      conflictSummaryRefreshKeyRef.current = refreshKey
      setConflictDetailsRefreshing(false)
      return
    }

    // Refresh conflicting PRs once to replace stale cached conflict summaries.
    conflictSummaryRefreshKeyRef.current = refreshKey
    setConflictDetailsRefreshing(true)
    void fetchPRForBranch(repo.path, branch, {
      force: true,
      repoId: repo.id,
      repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
      worktreeId: activeWorktreeId ?? undefined,
      linkedPRNumber: linkedPR,
      fallbackPRNumber: fallbackGitHubPRNumber ?? pr.number,
      reason: 'active'
    }).finally(() => {
      // The fetch can rerun this effect; only the current key may clear the spinner.
      if (conflictSummaryRefreshKeyRef.current === refreshKey) {
        setConflictDetailsRefreshing(false)
      }
    })
  }, [
    isPanelVisible,
    repo,
    isFolder,
    branch,
    isGitHubPRCacheTarget,
    pr,
    prCacheKey,
    prFetchedAt,
    activeWorktreeId,
    linkedPR,
    fallbackGitHubPRNumber,
    fetchPRForBranch,
    conflictSummaryRefreshKeyRef,
    setConflictDetailsRefreshing
  ])
}
