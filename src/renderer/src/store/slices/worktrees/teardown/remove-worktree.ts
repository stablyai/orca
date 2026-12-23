import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { beginHostQualifiedRemoval } from './host-qualified-worktree-removal'
import {
  classifyWorktreeRemovalFailure,
  getLockedWorktreeRemovalReason,
  PairedServerUpdateRequiredRemovalError
} from '../../../../../../shared/worktree/removal/removal'
import { wslBridgeOfflineRefusalDistro } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { StructuredSessionTeardownRefusedError } from '../../../../../../shared/worktree/removal/structured-session-teardown-refusal'
import { preservedBranchCleanupScopeKey } from '../../../../../../shared/git/branches/preserved-branch-cleanup'
import { getWorktreeDeleteStateKey } from './worktree-delete-state'
import { resolveWorktreeRemovalPreference } from './worktree-removal-preference'
import type { WorktreeSlice } from '../worktree-slice-contract'
import type { WorktreeSliceGet, WorktreeSliceSet } from '../listing/worktree-slice-types'
import type { CompleteWorktreeRemoval } from './remove-worktree-body'

/** The delete mark lands synchronously (callers leave the row right after); the heavy removal body loads on first use. */
export function createRemoveWorktree(
  set: WorktreeSliceSet,
  get: WorktreeSliceGet,
  completeRemoval: CompleteWorktreeRemoval
): WorktreeSlice['removeWorktree'] {
  const admitted = new Map<string, object>()
  const branchOwners = new Map<string, object>()
  return async (removalTarget, force, options) => {
    const worktreeId = removalTarget.id
    const policy = resolveWorktreeRemovalPreference(get(), removalTarget, force, options)
    // Enforce confirmed-host routing at this shared delete boundary so sidebar and cleanup cannot diverge onto same-ID twins (STA-4343).
    const requiredExecutionHostId = removalTarget.executionHostId
    const start = beginHostQualifiedRemoval(
      get,
      worktreeId,
      requiredExecutionHostId,
      policy.forgetLocalOnly,
      options?.ignoreWorkspaceCleanupScanSurvivors === true
    )
    if (!start.ok) {
      return { ok: false, error: start.error }
    }
    const {
      removalRoute,
      hostId,
      removalGenerationGuard,
      sameIdSurvivingHostId: catalogSurvivorHostId
    } = start
    const sameIdSurvivingHostId = catalogSurvivorHostId ?? options?.sameIdSurvivingHostId ?? null
    const deleteStateKey = getWorktreeDeleteStateKey(get(), worktreeId, requiredExecutionHostId)
    const deleteMark = {
      isDeleting: true,
      phase: 'deleting' as const,
      ...(requiredExecutionHostId ? { executionHostId: requiredExecutionHostId } : {}),
      error: null,
      canForceDelete: false,
      forceDeleteReason: null
    }
    const scope = preservedBranchCleanupScopeKey({
      worktreeId,
      hostId,
      runtimeEnvironmentId: removalRoute?.runtimeEnvironmentId ?? undefined
    })
    admitted.set(scope, deleteMark)
    const ownsBranchCleanup = () => branchOwners.get(scope) === deleteMark
    const claimBranchCleanup = () => {
      if (admitted.get(scope) !== deleteMark) {
        return false
      }
      branchOwners.set(scope, deleteMark)
      return true
    }
    set((s) => ({
      deleteStateByWorktreeId: { ...s.deleteStateByWorktreeId, [deleteStateKey]: deleteMark }
    }))

    try {
      return await completeRemoval({
        worktreeId,
        requiredExecutionHostId,
        options,
        policy,
        removalRoute,
        hostId,
        removalGenerationGuard,
        sameIdSurvivingHostId,
        deleteMark,
        branchCleanup: { scope, owns: ownsBranchCleanup, claim: claimBranchCleanup },
        deleteStateKey
      })
    } catch (err) {
      // Why: git refusing a non-force delete for dirty/untracked files is a handled user decision, not an app error.
      console.warn('Failed to remove worktree:', err)
      // Strip IPC/channel wrappers so the user-facing refusal leads the toast.
      const error = readIpcErrorDetail(err) ?? (err instanceof Error ? err.message : String(err))
      const sessionRefusal = err instanceof StructuredSessionTeardownRefusedError ? err.data : null
      // Read from main's English refusal, before the detail above is localized.
      const wslOfflineDistro = wslBridgeOfflineRefusalDistro(err)
      // Only archive-hook refusal can be retried via waiver rather than state repair; expose that toast choice (#19334).
      const { forceDeleteReason, canWaiveArchiveHook, locked } = classifyWorktreeRemovalFailure(
        error,
        {
          force: policy.force === true,
          allowUnverifiedPtyStop: policy.options?.allowUnverifiedPtyStop === true
        },
        sessionRefusal
      )
      const failureReason =
        err instanceof PairedServerUpdateRequiredRemovalError
          ? { reasonCode: 'paired-server-update-required' as const }
          : {}
      if (get().deleteStateByWorktreeId[deleteStateKey] !== deleteMark) {
        return { ok: false, error, ...failureReason, superseded: true }
      }
      set((s) => ({
        deleteStateByWorktreeId: {
          ...s.deleteStateByWorktreeId,
          [deleteStateKey]: {
            isDeleting: false,
            ...(requiredExecutionHostId ? { executionHostId: requiredExecutionHostId } : {}),
            error,
            canForceDelete: forceDeleteReason !== null,
            forceDeleteReason,
            ...(canWaiveArchiveHook ? { canWaiveArchiveHook: true } : {}),
            ...(wslOfflineDistro ? { wslOfflineDistro } : {}),
            ...(locked ? { lockReason: getLockedWorktreeRemovalReason(error) } : {})
          }
        }
      }))
      return { ok: false as const, error, ...failureReason }
    } finally {
      if (admitted.get(scope) === deleteMark) {
        admitted.delete(scope)
      }
      if (ownsBranchCleanup()) {
        branchOwners.delete(scope)
      }
    }
  }
}
