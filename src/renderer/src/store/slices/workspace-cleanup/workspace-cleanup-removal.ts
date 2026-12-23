import type { AppState } from '../../types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

import {
  type WorkspaceCleanupCandidate,
  type WorkspaceCleanupDismissal,
  type WorkspaceCleanupUnverifiedRemovalConsent,
  shouldForceWorkspaceCleanupRemoval
} from '../../../../../shared/workspace-cleanup/workspace-cleanup'
import {
  getWorkspaceCleanupCandidateIdentity,
  getWorkspaceCleanupHostIdentity,
  getWorkspaceCleanupIdentityWorktreeId
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import type { PreservedBranchCleanup } from '../../../../../shared/git/branches/preserved-branch-cleanup'
import { keptCheckoutCertainty } from '../../../../../shared/worktree/create-types'
import {
  preflightWorkspaceCleanupCandidates,
  resolveWorkspaceCleanupRemovalTargets,
  type WorkspaceCleanupRemovalTarget
} from './workspace-cleanup-removal-targets'
import { enrichWorkspaceCleanupCandidates } from './workspace-cleanup-candidate-enrichment'
import { translate } from '@/i18n/i18n'
import { invalidateWorkspaceCleanupScanProgress } from './workspace-cleanup-scan-progress'
import { indexCleanupCandidateHosts } from './workspace-cleanup-host-local-context'
import { assertWorkspaceCleanupAgentStopApproved } from './workspace-cleanup-agent-evidence'

export type WorkspaceCleanupFailureReasonCode =
  | 'uncommitted-changes'
  | 'locked-by-git'
  | 'agent-running'
  | 'git-status-unavailable'
  | 'changed-since-confirmation'
  | 'nested-workspace-failed'
  | 'workspace-missing'
  | 'force-needs-approval'
  | 'host-owner-unclear'
  | 'removal-failed'

export type WorkspaceCleanupFailure = {
  worktreeId: string
  executionHostId?: ExecutionHostId
  displayName: string
  branch?: string
  message: string
  reasonCode?: WorkspaceCleanupFailureReasonCode
  rawError?: string
  canDeleteAnyway?: boolean
  /** A timed-out or blocked delete whose real outcome is still pending; not a final failure. */
  provisional?: boolean
}
export type WorkspaceCleanupKeptReplacementFolder = {
  worktreeId: string
  executionHostId?: ExecutionHostId
  displayName: string
  branch?: string
}
export type WorkspaceCleanupRemoveResult = {
  removedIds: string[]
  removedIdentities: string[]
  removalGuards?: Map<string, (() => boolean) | undefined>
  failures: WorkspaceCleanupFailure[]
  keptReplacementFolders?: WorkspaceCleanupKeptReplacementFolder[]
  preservedBranches?: PreservedBranchCleanup[]
}
export type WorkspaceCleanupRemoveOptions = {
  approvedCandidates?: readonly WorkspaceCleanupCandidate[]
  snapshotPruneBatchId?: string
  unverifiedRemovalConsent?: WorkspaceCleanupUnverifiedRemovalConsent
  getConsentAttemptId?: (identity: string) => string | undefined
}

export async function removeWorkspaceCleanupCandidates(
  get: () => AppState,
  set: (
    partial: Partial<AppState> | ((state: AppState) => Partial<AppState>),
    replace?: false
  ) => void,
  worktreeIds: readonly string[],
  options?: WorkspaceCleanupRemoveOptions
): Promise<WorkspaceCleanupRemoveResult> {
  const removedIds: string[] = []
  const removed = new Map<string, (() => boolean) | undefined>()
  const failures: WorkspaceCleanupFailure[] = []
  const keptReplacementFolders: WorkspaceCleanupKeptReplacementFolder[] = []
  const preservedBranches: PreservedBranchCleanup[] = []

  // Carry confirmed owner throughout removal; re-deriving from active workspace can select a same-ID twin (STA-4343).
  const targets = resolveWorkspaceCleanupRemovalTargets(
    worktreeIds,
    get(),
    options?.approvedCandidates ? { approvedCandidates: options.approvedCandidates } : {}
  )
  const removableTargets: WorkspaceCleanupRemovalTarget[] = []
  for (const target of targets) {
    if (target.kind === 'unresolved') {
      failures.push(target.failure)
      continue
    }
    removableTargets.push(target)
  }

  // A scan can see an unlisted twin that the catalog alone cannot resolve at dispatch.
  const scannedHosts = new Map<string, Set<ExecutionHostId>>()
  const preflights = await preflightWorkspaceCleanupCandidates(
    removableTargets,
    get,
    (candidates, state) => {
      indexCleanupCandidateHosts(candidates, scannedHosts)
      return enrichWorkspaceCleanupCandidates(candidates, state, { applyDismissals: false })
    },
    {
      unverifiedRemovalConsent: options?.unverifiedRemovalConsent,
      getConsentAttemptId: options?.getConsentAttemptId
    }
  )
  const targetsToRemove: {
    target: WorkspaceCleanupRemovalTarget
    candidate: WorkspaceCleanupCandidate
    sameIdSurvivingHostId?: ExecutionHostId
    ignoreWorkspaceCleanupScanSurvivors?: boolean
  }[] = []

  for (const preflight of preflights) {
    if (!preflight.ok) {
      failures.push(preflight.failure)
      continue
    }
    targetsToRemove.push({
      target: preflight.target,
      candidate: preflight.candidate,
      ...(preflight.sameIdSurvivingHostId
        ? { sameIdSurvivingHostId: preflight.sameIdSurvivingHostId }
        : {})
    })
  }
  const scheduledRemovalIdentities = new Set(
    targetsToRemove.map(({ candidate }) => getWorkspaceCleanupCandidateIdentity(candidate))
  )
  for (const pendingRemoval of targetsToRemove) {
    if (
      pendingRemoval.sameIdSurvivingHostId &&
      scheduledRemovalIdentities.has(
        getWorkspaceCleanupHostIdentity(
          pendingRemoval.sameIdSurvivingHostId,
          pendingRemoval.candidate.worktreeId
        )
      )
    ) {
      delete pendingRemoval.sameIdSurvivingHostId
      pendingRemoval.ignoreWorkspaceCleanupScanSurvivors = true
    }
  }

  // Why: nested workspaces can belong to different repos; parent removal must
  // not race child cleanup hooks, PTY teardown, or metadata deletion.
  for (const { target, candidate, sameIdSurvivingHostId, ignoreWorkspaceCleanupScanSurvivors } of [
    ...targetsToRemove
  ].sort((a, b) => b.candidate.path.length - a.candidate.path.length)) {
    const result = await get().removeWorktree(
      { id: candidate.worktreeId, executionHostId: target.executionHostId },
      shouldForceWorkspaceCleanupRemoval(candidate),
      // Why: cleanup reports outcomes in its own summary toasts; per-row
      // preserved-branch warnings would stack one toast per removed row.
      {
        suppressPreservedBranchToast: true,
        assertBeforeDispatch: () =>
          assertWorkspaceCleanupAgentStopApproved(
            get(),
            candidate,
            target.approvedCandidate,
            scannedHosts.get(candidate.worktreeId)
          ),
        ...(sameIdSurvivingHostId ? { sameIdSurvivingHostId } : {}),
        ...(ignoreWorkspaceCleanupScanSurvivors
          ? { ignoreWorkspaceCleanupScanSurvivors: true }
          : {}),
        ...(options?.snapshotPruneBatchId
          ? { snapshotPruneBatchId: options.snapshotPruneBatchId }
          : {}),
        ...(candidate.git.missingCheckout ? { requireMissingCheckout: true } : {})
      }
    )
    if (result.ok) {
      if (result.preservedBranch) {
        preservedBranches.push({
          worktreeId: candidate.worktreeId,
          branchName: result.preservedBranch.branchName,
          expectedHead: result.preservedBranch.head,
          ...(result.preservedBranch.hostId ? { hostId: result.preservedBranch.hostId } : {}),
          ...(result.preservedBranch.runtimeEnvironmentId
            ? { runtimeEnvironmentId: result.preservedBranch.runtimeEnvironmentId }
            : {})
        })
      }
      if (!result.replacementCheckoutAtPath) {
        removedIds.push(candidate.worktreeId)
        removed.set(getWorkspaceCleanupCandidateIdentity(candidate), result.canPruneScan)
        continue
      }
    }
    if (result.ok && keptCheckoutCertainty(result) !== 'unconfirmed') {
      // Keeping a folder reused by a replacement checkout is a safeguard, not a failure.
      keptReplacementFolders.push({
        worktreeId: candidate.worktreeId,
        ...(target.executionHostId ? { executionHostId: target.executionHostId } : {}),
        displayName: candidate.displayName,
        ...(candidate.branch ? { branch: candidate.branch } : {})
      })
    } else {
      failures.push({
        worktreeId: candidate.worktreeId,
        ...(target.executionHostId ? { executionHostId: target.executionHostId } : {}),
        displayName: candidate.displayName,
        ...(candidate.branch ? { branch: candidate.branch } : {}),
        ...(!result.ok
          ? {
              message: result.error,
              rawError: result.error
            }
          : {
              reasonCode: 'git-status-unavailable' as const,
              message: translate(
                'workspaceCleanup.removal.gitUnconfirmed',
                "Couldn't check with Git, so cleanup didn't finish"
              )
            })
      })
    }
  }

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
  if (removedIdentities.size > 0) {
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

  return {
    removedIds,
    removedIdentities: [...removed.keys()],
    ...(Array.from(removed.values()).some(Boolean) && { removalGuards: removed }),
    failures,
    ...(keptReplacementFolders.length > 0 ? { keptReplacementFolders } : {}),
    ...(preservedBranches.length > 0 ? { preservedBranches } : {})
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
