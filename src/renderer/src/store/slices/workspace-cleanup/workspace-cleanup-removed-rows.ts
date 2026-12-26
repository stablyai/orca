import type { WorkspaceCleanupDismissal } from '../../../../../shared/workspace-cleanup/workspace-cleanup'
import {
  getWorkspaceCleanupCandidateIdentity,
  getWorkspaceCleanupIdentityWorktreeId
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import type { AppStoreSet } from '../../types'
import { invalidateWorkspaceCleanupScanProgress } from './workspace-cleanup-scan-progress'

/** Drops removed rows, with their dismissals and viewed marks, from the last scan. */
export function forgetRemovedRows(
  set: AppStoreSet,
  removedIds: readonly string[],
  /** By host-qualified identity; a check returning false means the scan may already show a replacement. */
  removed: ReadonlyMap<string, (() => boolean) | undefined>
): void {
  // A replacement can republish the same IDs while another row is still deleting.
  const removedIdentities = new Set<string>()
  const survivingWorktreeIds = new Set<string>()
  for (const [identity, canPruneScan] of removed) {
    if (canPruneScan?.() === false) {
      survivingWorktreeIds.add(getWorkspaceCleanupIdentityWorktreeId(identity))
    } else {
      removedIdentities.add(identity)
    }
  }
  if (removedIdentities.size === 0) {
    return
  }
  invalidateWorkspaceCleanupScanProgress()
  let prunableWorktreeIds = new Set(removedIds)
  set((state) => {
    const remainingCandidates = state.workspaceCleanupScan?.candidates.filter(
      (candidate) => !removedIdentities.has(getWorkspaceCleanupCandidateIdentity(candidate))
    )
    // Same-ID survivors share dismissal/viewed keys; retain their marks or ignored rows reappear.
    for (const candidate of remainingCandidates ?? []) {
      survivingWorktreeIds.add(candidate.worktreeId)
    }
    prunableWorktreeIds = new Set(
      removedIds.filter((worktreeId) => !survivingWorktreeIds.has(worktreeId))
    )
    return {
      workspaceCleanupLoading: false,
      workspaceCleanupScanSettledAt: null,
      workspaceCleanupScanFleetSignature: null,
      workspaceCleanupGitAttempted: state.workspaceCleanupGitAttempted
        ? {
            ...state.workspaceCleanupGitAttempted,
            identities: state.workspaceCleanupGitAttempted.identities.filter(
              (identity) => !removedIdentities.has(identity)
            )
          }
        : null,
      workspaceCleanupScan:
        state.workspaceCleanupScan && remainingCandidates
          ? { ...state.workspaceCleanupScan, candidates: remainingCandidates }
          : state.workspaceCleanupScan,
      // Why: dismissals and viewed marks for removed worktrees are dead
      // weight in the store and in every persisted-dismissals write.
      workspaceCleanupDismissals: pruneWorkspaceCleanupDismissals(
        state.workspaceCleanupDismissals,
        prunableWorktreeIds
      ),
      workspaceCleanupViewedCandidates: pruneWorkspaceCleanupRecord(
        state.workspaceCleanupViewedCandidates,
        removedIdentities
      )
    }
  })
  if (prunableWorktreeIds.size > 0) {
    void window.api.workspaceCleanup
      .dismiss({ dismissals: [], removedWorktreeIds: [...prunableWorktreeIds] })
      .catch((error: unknown) => {
        console.warn('Failed to prune persisted cleanup dismissals', error)
      })
  }
}

function pruneWorkspaceCleanupDismissals(
  dismissals: Record<string, WorkspaceCleanupDismissal>,
  removedIds: ReadonlySet<string>
): Record<string, WorkspaceCleanupDismissal> {
  if (!Object.values(dismissals).some((dismissal) => removedIds.has(dismissal.worktreeId))) {
    return dismissals
  }
  return Object.fromEntries(
    Object.entries(dismissals).filter(([, dismissal]) => !removedIds.has(dismissal.worktreeId))
  )
}

function pruneWorkspaceCleanupRecord<T>(
  record: Record<string, T>,
  removedIds: ReadonlySet<string>
) {
  if (!Object.keys(record).some((id) => removedIds.has(id))) {
    return record
  }
  return Object.fromEntries(Object.entries(record).filter(([id]) => !removedIds.has(id)))
}
