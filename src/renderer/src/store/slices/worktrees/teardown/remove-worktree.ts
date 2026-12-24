import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import {
  beginHostQualifiedRemoval,
  type HostQualifiedRemovalStart
} from './host-qualified-worktree-removal'
import {
  CheckoutIdentityRefusal,
  classifyWorktreeRemovalFailure,
  getLockedWorktreeRemovalReason,
  PairedServerUpdateRequiredRemovalError,
  SUBMODULE_REMOVAL_REFUSAL,
  UNSAVED_DRAFTS_REMOVAL_REFUSAL,
  type WorktreeRemovalFailureVerdict
} from '../../../../../../shared/worktree/removal/removal'
import { wslBridgeOfflineRefusalDistro } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { StructuredSessionTeardownRefusedError } from '../../../../../../shared/worktree/removal/structured-session-teardown-refusal'
import { preservedBranchCleanupScopeKey } from '../../../../../../shared/git/branches/preserved-branch-cleanup'
import { errorMessage } from '../../../../../../shared/errors/error-message'
import { getWorktreeDeleteStateKey } from './worktree-delete-state'
import { resolveWorktreeRemovalPreference } from './worktree-removal-preference'
import {
  getWorktreeRemovalAmbiguousError,
  getWorktreeRemovalHostChangedError
} from '../listing/worktree-slice-constants'
import { remoteHostCollisionError } from './host-qualified-worktree-removal-completion'
import { isWorktreeRemovalReplyLost } from './host-worktree-removal-state'
import * as wo from '@/diagnostics/telemetry/workflow-outcomes'
import type * as ws from '../../../../../../shared/telemetry/schemas/telemetry-workflow-outcome-schemas'
import type * as branches from './preserved-branch-cleanup-target'
import type { WorktreeSlice } from '../worktree-slice-contract'
import type { WorktreeDeleteState } from './worktree-delete-state-types'
import type { RemoveWorktreeResult } from '../../../../../../shared/worktree/create-types'
import type { AppStoreGet, AppStoreSet } from '../../../types'

export type RemovalOutcome = {
  archive: ws.WorkspaceDeleteArchive
  mirrorOnly?: boolean
  phase: wo.WorkspaceDeleteErrorPhase
}
export const resolveArchiveDisposition = (
  r: RemoveWorktreeResult | undefined,
  w: boolean
): ws.WorkspaceDeleteArchive =>
  (r?.archiveHookOverride && 'waived') ||
  (r?.archiveHookRan === true && 'ran') ||
  ((r?.archiveHookSkipped !== undefined || w || r?.warning?.includes('archive hook skipped')) &&
    'skipped') ||
  'none_reported'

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
  outcome?: RemovalOutcome
}
export type CompleteWorktreeRemoval = (
  removal: AdmittedWorktreeRemoval
) => ReturnType<WorktreeSlice['removeWorktree']>

const resolveMode = (
  o: Parameters<WorktreeSlice['removeWorktree']>[2],
  p: ReturnType<typeof resolveWorktreeRemovalPreference>
): ws.WorkspaceDeleteOutcomeMode =>
  (o?.allowUnverifiedPtyStop && 'force_override') ||
  (o?.allowFailedArchiveHook && 'archive_override') ||
  (p.options?.allowUnverifiedPtyStop && 'always_force') ||
  'confirmed'

function recordDeleteCatch(
  tel: wo.WorkflowTelemetryInput,
  mode: ws.WorkspaceDeleteOutcomeMode,
  err: unknown,
  error: string,
  v: WorktreeRemovalFailureVerdict,
  wslOff: boolean,
  phase: wo.WorkspaceDeleteErrorPhase
): void {
  if (!wo.hasWorkspaceDeleteFailureSlot(tel, mode)) {
    return
  }
  if (v.canWaiveArchiveHook) {
    return wo.recordWorkspaceDelete(tel, mode, 'failed', 'blocked', 'archive_failed')
  }
  const blocked: ws.WorkspaceDeleteBlockedReason | null =
    (err instanceof PairedServerUpdateRequiredRemovalError && 'host_update_required') ||
    (err instanceof CheckoutIdentityRefusal &&
      (error.includes('cannot confirm the checkout')
        ? 'checkout_unconfirmed'
        : 'checkout_replaced')) ||
    (v.locked && 'locked') ||
    (error.includes(SUBMODULE_REMOVAL_REFUSAL) && 'submodule_guard') ||
    v.forceDeleteReason ||
    (error.includes(UNSAVED_DRAFTS_REMOVAL_REFUSAL) && 'unsaved_drafts') ||
    null
  if (blocked) {
    return wo.recordWorkspaceDelete(tel, mode, 'none_reported', 'blocked', blocked)
  }
  const failed: ws.WorkspaceDeleteFailedReason =
    ((error === getWorktreeRemovalHostChangedError() ||
      error === getWorktreeRemovalAmbiguousError() ||
      error === remoteHostCollisionError().message) &&
      'host_selection') ||
    (wslOff && 'offline') ||
    (phase === 'removal_dispatch' && isWorktreeRemovalReplyLost(err) && 'reply_lost') ||
    wo.classifyTransportError(err, error) ||
    phase
  wo.recordWorkspaceDelete(tel, mode, 'none_reported', 'failed', failed)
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
    const mode = resolveMode(options, policy)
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
      if (trackOutcome) {
        const t = get().settings?.telemetry
        wo.recordWorkspaceDelete(t, mode, 'none_reported', 'failed', 'host_selection')
      }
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
    const outcome: RemovalOutcome = { archive: 'none_reported', phase: 'archive_preparation' }

    try {
      const result = await completeRemoval({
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
        outcome
      })
      if (trackOutcome && result.ok) {
        const t = get().settings?.telemetry
        if ('replacementCheckoutAtPath' in result && result.replacementCheckoutAtPath === true) {
          const r = result.replacementCheckoutUnconfirmed
            ? 'checkout_unconfirmed'
            : 'checkout_replaced'
          wo.recordWorkspaceDelete(t, mode, outcome.archive, 'blocked', r)
        } else {
          wo.recordWorkspaceDelete(t, mode, outcome.archive, 'success', outcome.mirrorOnly === true)
        }
      }
      return result
    } catch (err) {
      // Why: git refusing a non-force delete for dirty/untracked files is a handled user decision, not an app error.
      console.warn('Failed to remove worktree:', err)
      // Strip IPC/channel wrappers so the user-facing refusal leads the toast.
      const error = readIpcErrorDetail(err) ?? errorMessage(err)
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
      if (trackOutcome) {
        const t = get().settings?.telemetry
        recordDeleteCatch(t, mode, err, error, verdict, wslOfflineDistro !== null, outcome.phase)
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
      branchCleanup.claim?.dispose()
    }
  }
}
