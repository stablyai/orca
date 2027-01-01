import type { AppState, AppStoreSet } from '../../types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

import {
  type WorkspaceCleanupCandidate,
  type WorkspaceCleanupUnverifiedRemovalConsent,
  shouldForceWorkspaceCleanupRemoval
} from '#shared/workspace-cleanup/workspace-cleanup'
import {
  getWorkspaceCleanupCandidateIdentity,
  getWorkspaceCleanupHostIdentity
} from '#shared/workspace-cleanup/workspace-cleanup-host-identity'
import type { PreservedBranchCleanup } from '#shared/git/branches/preserved-branch-cleanup'
import { SHOWN_CHECKOUT_REFUSAL_SUFFIX } from '#shared/worktree/removal/removal'
import { keptCheckoutCertainty } from '#shared/worktree/create-types'
import {
  preflightWorkspaceCleanupCandidates,
  resolveWorkspaceCleanupRemovalTargets,
  type WorkspaceCleanupRemovalTarget
} from './workspace-cleanup-removal-targets'
import { enrichWorkspaceCleanupCandidates } from './workspace-cleanup-candidate-enrichment'
import { translate } from '@/i18n/i18n'
import { forgetRemovedRows } from './workspace-cleanup-removed-rows'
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
  | 'paired-server-update-required'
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
  /** For deletes dispatched after their batch ended: work to discard must be confirmed again. */
  approvalExpired?: boolean
  snapshotPruneBatchId?: string
  unverifiedRemovalConsent?: WorkspaceCleanupUnverifiedRemovalConsent
  getConsentAttemptId?: (identity: string) => string | undefined
}

export async function removeWorkspaceCleanupCandidates(
  get: () => AppState,
  set: AppStoreSet,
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
      approvalExpired: options?.approvalExpired,
      unverifiedRemovalConsent: options?.unverifiedRemovalConsent,
      getConsentAttemptId: options?.getConsentAttemptId
    }
  )
  const scheduled: ScheduledRemoval[] = []
  for (const preflight of preflights) {
    if (preflight.ok) {
      const { target, candidate, sameIdSurvivingHostId } = preflight
      scheduled.push({
        target,
        candidate,
        ...(sameIdSurvivingHostId ? { sameIdSurvivingHostId } : {})
      })
    } else {
      failures.push(preflight.failure)
    }
  }

  // Why: nested workspaces can belong to different repos; parent removal must
  // not race child cleanup hooks, PTY teardown, or metadata deletion.
  for (const { target, candidate, sameIdSurvivingHostId, ignoreWorkspaceCleanupScanSurvivors } of [
    ...withoutScheduledSurvivors(scheduled)
  ].sort((a, b) => b.candidate.path.length - a.candidate.path.length)) {
    const result = await get().removeWorktree(
      {
        id: candidate.worktreeId,
        executionHostId: target.executionHostId,
        checkoutId: target.approvedCandidate?.checkoutId ?? candidate.checkoutId ?? null
      },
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
    if (result.ok && result.preservedBranch) {
      preservedBranches.push(result.preservedBranch.cleanup)
    }
    if (result.ok && !result.replacementCheckoutAtPath) {
      removedIds.push(candidate.worktreeId)
      removed.set(getWorkspaceCleanupCandidateIdentity(candidate), result.canPruneScan)
    } else if (
      result.ok &&
      result.replacementCheckoutAtPath &&
      keptCheckoutCertainty(result) !== 'unconfirmed'
    ) {
      // Keeping a folder reused by a replacement checkout is a safeguard, not a failure.
      keptReplacementFolders.push(describeRow(target, candidate))
    } else if (!result.ok && result.error.includes(SHOWN_CHECKOUT_REFUSAL_SUFFIX)) {
      failures.push({
        ...describeRow(target, candidate),
        reasonCode: 'changed-since-confirmation',
        message: translate(
          'auto.store.slices.workspace.cleanup.changedSinceConfirmation',
          'Workspace changed after confirmation. Refresh to review it before removing.'
        )
      })
    } else {
      failures.push({
        ...describeRow(target, candidate),
        ...(!result.ok
          ? {
              ...(result.reasonCode ? { reasonCode: result.reasonCode } : {}),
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

  forgetRemovedRows(set, removedIds, removed)

  return {
    removedIds,
    removedIdentities: [...removed.keys()],
    ...(Array.from(removed.values()).some(Boolean) && { removalGuards: removed }),
    failures,
    ...(keptReplacementFolders.length > 0 ? { keptReplacementFolders } : {}),
    ...(preservedBranches.length > 0 ? { preservedBranches } : {})
  }
}

type ScheduledRemoval = {
  target: WorkspaceCleanupRemovalTarget
  candidate: WorkspaceCleanupCandidate
  /** Another host's row with this ID, which outlives the removal. */
  sameIdSurvivingHostId?: ExecutionHostId
  ignoreWorkspaceCleanupScanSurvivors?: boolean
}

/** A same-ID row on another host does not survive when this run removes it too. */
function withoutScheduledSurvivors(scheduled: readonly ScheduledRemoval[]): ScheduledRemoval[] {
  const identities = new Set(
    scheduled.map(({ candidate }) => getWorkspaceCleanupCandidateIdentity(candidate))
  )
  return scheduled.map((removal) => {
    const { target, candidate, sameIdSurvivingHostId } = removal
    return sameIdSurvivingHostId &&
      identities.has(getWorkspaceCleanupHostIdentity(sameIdSurvivingHostId, candidate.worktreeId))
      ? { target, candidate, ignoreWorkspaceCleanupScanSurvivors: true }
      : removal
  })
}

function describeRow(
  target: WorkspaceCleanupRemovalTarget,
  candidate: WorkspaceCleanupCandidate
): WorkspaceCleanupKeptReplacementFolder {
  return {
    worktreeId: candidate.worktreeId,
    ...(target.executionHostId ? { executionHostId: target.executionHostId } : {}),
    displayName: candidate.displayName,
    ...(candidate.branch ? { branch: candidate.branch } : {})
  }
}
