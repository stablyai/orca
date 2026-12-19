import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { beginHostQualifiedRemoval } from './host-qualified-worktree-removal'
import { getLockedWorktreeRemovalReason } from '../../../../../../shared/worktree/removal/removal'
import { classifyThrownWorktreeRemovalFailure } from './worktree-removal-failure'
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
    set((s) => ({
      deleteStateByWorktreeId: {
        ...s.deleteStateByWorktreeId,
        [deleteStateKey]: {
          isDeleting: true,
          phase: 'deleting',
          ...(requiredExecutionHostId ? { executionHostId: requiredExecutionHostId } : {}),
          error: null,
          canForceDelete: false,
          forceDeleteReason: null
        }
      }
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
        deleteStateKey
      })
    } catch (err) {
      // Why: git refusing a non-force delete for dirty/untracked files is a handled user decision, not an app error.
      console.warn('Failed to remove worktree:', err)
      // Strip IPC/channel wrappers so the user-facing refusal leads the toast.
      const error = readIpcErrorDetail(err) ?? (err instanceof Error ? err.message : String(err))
      // Only archive-hook refusal can be retried via waiver rather than state repair; expose that toast choice (#19334).
      const {
        forceDeleteReason,
        canWaiveArchiveHook,
        locked,
        workspaceProcesses,
        workspaceProcessesNested
      } = classifyThrownWorktreeRemovalFailure(err, error, {
        force: policy.force === true,
        allowUnverifiedPtyStop: policy.options?.allowUnverifiedPtyStop === true
      })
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
            ...(workspaceProcesses ? { workspaceProcesses } : {}),
            ...(workspaceProcessesNested ? { workspaceProcessesNested } : {}),
            ...(locked ? { lockReason: getLockedWorktreeRemovalReason(error) } : {})
          }
        }
      }))
      return { ok: false as const, error }
    }
  }
}
