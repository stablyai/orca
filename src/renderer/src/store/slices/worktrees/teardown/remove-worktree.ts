import { readIpcErrorDetailOrName } from '@/runtime/errors/ipc-error'
import {
  beginHostQualifiedRemoval,
  type HostQualifiedRemovalStart
} from './host-qualified-worktree-removal'
import {
  classifyWorktreeRemovalFailure,
  getLockedWorktreeRemovalReason,
  PairedServerUpdateRequiredRemovalError
} from '#shared/worktree/removal/removal'
import { wslBridgeOfflineRefusalDistro } from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { StructuredSessionTeardownRefusedError } from '#shared/worktree/removal/structured-session-teardown-refusal'
import { preservedBranchCleanupScopeKey } from '#shared/git/branches/preserved-branch-cleanup'
import { askOnceMoreWhenArchiveHookChanged } from './archive-hook-changed-retry'
import { getWorktreeDeleteStateKey } from './worktree-delete-state'
import { holdConfirmedDiscards } from './removed-workspace-unsaved-files'
import { resolveWorktreeRemovalPreference } from './worktree-removal-preference'
import type * as wo from '@/diagnostics/telemetry/workflow-outcomes'
import type * as branches from './preserved-branch-cleanup-target'
import type { captureRemovalCheckout } from './host-qualified-worktree-removal-completion'
import type { WorktreeSlice } from '../worktree-slice-contract'
import type { WorktreeDeleteState } from './worktree-delete-state-types'
import type { AppStoreGet, AppStoreSet } from '../../../types'

export type AdmittedWorktreeRemoval = Pick<
  Extract<HostQualifiedRemovalStart, { ok: true }>,
  'removalRoute' | 'hostId' | 'removalGenerationGuard' | 'sameIdSurvivingHostId'
> & {
  worktreeId: string
  requiredExecutionHostId: Parameters<WorktreeSlice['removeWorktree']>[0]['executionHostId']
  options: Parameters<WorktreeSlice['removeWorktree']>[2]
  policy: ReturnType<typeof resolveWorktreeRemovalPreference>
  deleteStateKey: string
  deleteMark: WorktreeDeleteState
  branchCleanup: {
    scope: string
    current: () => boolean
    claim?: ReturnType<typeof branches.suspendPreservedBranchCleanup>
  }
  /** Captured before the first question, so no answer can approve a replacement. */
  confirmed: { checkout?: ReturnType<typeof captureRemovalCheckout> }
  outcome?: wo.RemovalOutcome
  archiveChangedSinceApproval?: boolean
}
export type CompleteWorktreeRemoval = (
  removal: AdmittedWorktreeRemoval
) => ReturnType<WorktreeSlice['removeWorktree']>

type DeleteEmit = (m: typeof wo, t: wo.WorkflowTelemetryInput) => void
const emitDelete = (on: boolean, get: AppStoreGet, run: DeleteEmit): void => {
  const t = on ? get().settings?.telemetry : undefined
  if (t?.optedIn === true && typeof t.installId === 'string' && t.installId.startsWith('00')) {
    // Keep telemetry schemas and classifiers off the renderer boot graph (#71524).
    void import('@/diagnostics/telemetry/workflow-outcomes').then(
      (m) => run(m, t),
      () => undefined
    )
  }
}

/** The delete mark lands synchronously (callers leave the row right after); the heavy removal body loads on first use. */
export function createRemoveWorktree(
  set: AppStoreSet,
  get: AppStoreGet,
  completeRemoval: CompleteWorktreeRemoval
): WorktreeSlice['removeWorktree'] {
  const admitted = new Map<string, object>()
  return async (removalTarget, force, options) => {
    const worktreeId = removalTarget.id
    const policy = resolveWorktreeRemovalPreference(get(), removalTarget, force, options)
    const trackOutcome = !policy.forgetLocalOnly && options?.requireMissingCheckout !== true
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
      emitDelete(trackOutcome, get, (m, t) => m.recordDeleteResult(t, options, policy.options))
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
    const branchCleanup: AdmittedWorktreeRemoval['branchCleanup'] = {
      scope,
      current: () => admitted.get(scope) === deleteMark
    }
    set((s) => ({
      deleteStateByWorktreeId: { ...s.deleteStateByWorktreeId, [deleteStateKey]: deleteMark }
    }))
    const outcome: wo.RemovalOutcome = { archive: 'none_reported', phase: 'archive_preparation' }
    const confirmed: AdmittedWorktreeRemoval['confirmed'] = {}
    const releaseDiscards = holdConfirmedDiscards(options?.confirmedDiscards)

    try {
      const result = await askOnceMoreWhenArchiveHookChanged((archiveChangedSinceApproval) => {
        // A refused claim cannot own the second attempt's branch cleanup.
        branchCleanup.claim?.dispose()
        branchCleanup.claim = undefined
        return completeRemoval({
          worktreeId,
          requiredExecutionHostId,
          options,
          policy,
          removalRoute,
          hostId,
          removalGenerationGuard,
          sameIdSurvivingHostId,
          deleteMark,
          branchCleanup,
          deleteStateKey,
          confirmed,
          outcome,
          archiveChangedSinceApproval
        })
        // Nested worktrees may be gone already, so the approved list no longer fits a second attempt.
      }, !options?.approvedNestedWorktrees)
      if (trackOutcome && result.ok) {
        emitDelete(true, get, (m, t) =>
          m.recordDeleteResult(t, options, policy.options, outcome, result)
        )
      }
      return result
    } catch (err) {
      // Why: git refusing a non-force delete for dirty/untracked files is a handled user decision, not an app error.
      console.warn('Failed to remove worktree:', err)
      // Strip IPC/channel wrappers so the user-facing refusal leads the toast.
      const error = readIpcErrorDetailOrName(err)
      const sessionRefusal = err instanceof StructuredSessionTeardownRefusedError ? err.data : null
      // Read from main's English refusal, before the detail above is localized.
      const wslOfflineDistro = wslBridgeOfflineRefusalDistro(err)
      // Only archive-hook refusal can be retried via waiver rather than state repair; expose that toast choice (#19334).
      const verdict = classifyWorktreeRemovalFailure(
        error,
        {
          force: policy.force === true,
          allowUnverifiedPtyStop: policy.options?.allowUnverifiedPtyStop === true
        },
        sessionRefusal
      )
      const { forceDeleteReason, canWaiveArchiveHook, locked } = verdict
      const failureReason =
        err instanceof PairedServerUpdateRequiredRemovalError
          ? { reasonCode: 'paired-server-update-required' as const }
          : {}
      if (get().deleteStateByWorktreeId[deleteStateKey] !== deleteMark) {
        return { ok: false, error, ...failureReason, superseded: true }
      }
      emitDelete(trackOutcome, get, (m, t) =>
        m.recordDeleteCatch(t, options, policy.options, {
          err,
          error,
          v: verdict,
          wslOff: wslOfflineDistro !== null,
          out: outcome
        })
      )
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
      releaseDiscards()
      if (admitted.get(scope) === deleteMark) {
        admitted.delete(scope)
      }
      branchCleanup.claim?.dispose()
    }
  }
}
