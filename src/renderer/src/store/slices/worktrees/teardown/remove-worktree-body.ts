import { getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'
import { parseExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { runtimeTargetForOwnerEnvironment } from '../../../../runtime/rpc/targets/runtime-client-target'
import { forgetHugeRepoWarningDismissalsForWorktrees } from '@/lib/source-control/warnings/source-control-huge-repo-warning-dismissals'
import { forgetWorktreeSleepIntent } from '@/lib/workspace/sleep/worktree-sleep-intent'
import {
  resolveWorktreeOperationRouteResult,
  resolveWorktreeOperationRouteResultForHost
} from '@/lib/workspace/ownership/worktree-operation-route'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { HostQualifiedRemovalStart } from './host-qualified-worktree-removal'
import {
  capturePairedRemoval,
  completeSameIdHostScopedRemoval,
  findWorktreeOnConfirmedHost,
  remoteHostCollisionError
} from './host-qualified-worktree-removal-completion'
import {
  resolveSameIdSurvivingHostId,
  prepareHostScopedRemovalCompletion
} from './host-qualified-worktree-row-removal'
import { keepReplaced } from './worktree-delete-state'
import { pruneHostedReviewLinkMutationGenerations } from '../metadata/hosted-review-link-mutation'
import { rememberAuthoritativelyRemovedWorktrees } from '../listing/authoritative-worktree-removal-memory'
import * as branches from './preserved-branch-cleanup-target'
import {
  isRuntimeRepoNotFoundError,
  isRuntimeSelectorNotFoundError
} from '../listing/runtime-worktree-rpc-errors'
import { recordRemovedWorktreeSnapshotPrune } from './removed-worktree-snapshot-prune'
import { retireRemovedWorktreeCommitDrafts } from '@/lib/source-control/drafts/source-control-commit-draft-session'
import { dispatchWorktreeRemoval } from './dispatch-worktree-removal'
import { tearDownRemovedWorktreeRendererState } from './removed-worktree-renderer-teardown'
import {
  captureWorktreeStateBeforeRemoval,
  retireWorktreeDraftOwners
} from './worktree-state-before-removal'
import type { resolveWorktreeRemovalPreference } from './worktree-removal-preference'
import { completePreservedBranchCleanup } from './complete-preserved-branch-cleanup'
import { prepareWorktreeArchiveHookRemoval } from './archive-hook-warning-toast'
import type { WorktreeSlice } from '../worktree-slice-contract'
import type { WorktreeDeleteState } from './worktree-delete-state-types'
import type { WorktreeSliceGet, WorktreeSliceSet } from '../listing/worktree-slice-types'
import type { RemoveWorktreeResult } from '../../../../../../shared/worktree/create-types'

/** Removal state removeWorktree settles synchronously (delete mark, route, generation guard) before this runs. */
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
}

export type CompleteWorktreeRemoval = (
  removal: AdmittedWorktreeRemoval
) => ReturnType<WorktreeSlice['removeWorktree']>

export function createCompleteWorktreeRemoval(
  set: WorktreeSliceSet,
  get: WorktreeSliceGet
): CompleteWorktreeRemoval {
  return async ({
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
    deleteStateKey
  }) => {
    const repoId = getRepoIdFromWorktreeId(worktreeId)
    // forget-local touches no remote/archive hooks; read current trust so concurrent same-repo deletes share one approval.
    const archiveHook = await prepareWorktreeArchiveHookRemoval(
      get,
      repoId,
      hostId,
      policy.forgetLocalOnly,
      removalRoute?.runtimeEnvironmentId
    )

    const worktreeBeforeRemoval = findWorktreeOnConfirmedHost(
      get,
      worktreeId,
      requiredExecutionHostId
    )
    let beforeRemoval = captureWorktreeStateBeforeRemoval(get(), worktreeId, hostId)
    // Why: forget-local clears Orca's records via local IPC regardless of host — the remote is gone or unreachable.
    const target = runtimeTargetForOwnerEnvironment(removalRoute?.runtimeEnvironmentId ?? null)
    const paired = target.kind === 'environment' && !policy.forgetLocalOnly
    const ignoreScan = options?.ignoreWorkspaceCleanupScanSurvivors === true
    const hasTwin = () =>
      sameIdSurvivingHostId != null ||
      resolveSameIdSurvivingHostId(get(), worktreeId, hostId ?? null) !== null
    const original =
      paired && hasTwin()
        ? await capturePairedRemoval(target, requiredExecutionHostId, worktreeId, get)
        : undefined
    const { proof, samePairing = () => true } = original ?? {}
    const branch = branches.captureBranchOwner(target, proof?.runtimeId)
    if (!policy.forgetLocalOnly) {
      removalGenerationGuard?.assertCurrent(proof?.runtimeId)
    }
    const ownsBranchCleanup = () => branchCleanup.claim?.owns() === true
    let removalResult: RemoveWorktreeResult
    let snapshotPruneHandledByLocalMain = policy.forgetLocalOnly || target.kind === 'local'
    try {
      removalResult = await dispatchWorktreeRemoval({
        worktreeId,
        hostId,
        force: policy.force,
        skipArchive: archiveHook.skipArchive,
        get,
        target,
        options: policy.options,
        proof,
        recordRuntime: branch?.recordRuntime,
        onRefused: () => branchCleanup.claim?.refuse(),
        assertCurrent: () => {
          removalGenerationGuard?.assertCurrent(proof?.runtimeId)
          if (!samePairing() || (paired && !proof && hasTwin()) || !branchCleanup.current()) {
            throw remoteHostCollisionError()
          }
          branchCleanup.claim ??= branches.suspendPreservedBranchCleanup(branchCleanup.scope)
        }
      })
    } catch (error) {
      if (
        paired &&
        samePairing() &&
        (!proof ||
          (error instanceof RuntimeRpcCallError &&
            error.response._meta?.runtimeId === proof.runtimeId)) &&
        (isRuntimeRepoNotFoundError(error) || isRuntimeSelectorNotFoundError(error))
      ) {
        // Missing means stale mirror; ambiguous or changed ownership must fail closed.
        const currentResolution = requiredExecutionHostId
          ? resolveWorktreeOperationRouteResultForHost(get(), worktreeId, requiredExecutionHostId)
          : resolveWorktreeOperationRouteResult(get(), worktreeId)
        if (currentResolution.kind === 'ambiguous') {
          throw error
        }
        if (currentResolution.kind === 'resolved') {
          removalGenerationGuard?.assertCurrent()
        }
        try {
          removalResult = await window.api.worktrees.forgetLocal({
            worktreeId,
            hostId,
            ...(options?.snapshotPruneBatchId
              ? { snapshotPruneBatchId: options.snapshotPruneBatchId }
              : {})
          })
          snapshotPruneHandledByLocalMain = true
        } catch (fallbackError) {
          // Preserve the remote verdict as fallback failure context.
          throw new Error(
            fallbackError instanceof Error ? fallbackError.message : String(fallbackError),
            { cause: error }
          )
        }
      } else {
        throw error
      }
    } finally {
      branchCleanup.claim?.release()
    }

    if (removalResult?.replacementCheckoutAtPath) {
      return keepReplaced(set, deleteStateKey, removalResult)
    }

    if (samePairing()) {
      retireRemovedWorktreeCommitDrafts(worktreeId, requiredExecutionHostId ?? hostId)
      beforeRemoval = retireWorktreeDraftOwners(beforeRemoval)
    }

    // A replacement's scan can already own these IDs. Leave stale cached rows to its next scan.
    if (!snapshotPruneHandledByLocalMain && samePairing()) {
      await recordRemovedWorktreeSnapshotPrune({
        pairing:
          proof && target.kind === 'environment'
            ? { environmentId: target.environmentId, revision: proof.revision() }
            : undefined,
        worktreeId,
        hostId,
        snapshotPruneBatchId: options?.snapshotPruneBatchId
      })
    }

    const { vmCleanup: pairedVmCleanup, canPruneScan } = original ?? {}
    const branchTarget = branch?.target(removalResult?.preservedBranchRuntimeId) ?? target
    // A new pairing can own the same IDs by now. Finish the old deletion without touching its successor.
    if (requiredExecutionHostId) {
      const detached = !samePairing()
      if (detached && get().deleteStateByWorktreeId[deleteStateKey] === deleteMark) {
        get().clearWorktreeDeleteState(worktreeId, hostId)
      }
      const survivor =
        resolveSameIdSurvivingHostId(get(), worktreeId, requiredExecutionHostId, ignoreScan) ??
        sameIdSurvivingHostId
      if (
        detached ||
        (survivor &&
          prepareHostScopedRemovalCompletion(
            set,
            worktreeId,
            requiredExecutionHostId,
            survivor,
            ignoreScan
          ))
      ) {
        const scopedResult = await completeSameIdHostScopedRemoval({
          set,
          get,
          worktreeId,
          requiredExecutionHostId,
          removalResult,
          removalRoute,
          target: branchTarget,
          worktreeBeforeRemoval,
          suppressPreservedBranchToast: options?.suppressPreservedBranchToast === true,
          paired: pairedVmCleanup,
          samePairing,
          ownsBranchCleanup
        })
        archiveHook.warn(removalResult)
        return canPruneScan ? { ...scopedResult, canPruneScan } : scopedResult
      }
    }

    // Why: invalidate stale probes once deletion is authoritative, so an old toast can't mutate a same-path replacement.
    forgetHugeRepoWarningDismissalsForWorktrees([worktreeId])
    forgetWorktreeSleepIntent(worktreeId)
    // Record unreachable forget-local removal to fence in-flight metadata reads; disconnected polls cannot correct resurrection.
    if (hostId && parseExecutionHostId(hostId)?.kind === 'ssh') {
      rememberAuthoritativelyRemovedWorktrees(hostId, [worktreeId])
    }

    const worktreeDisplayName = worktreeBeforeRemoval?.displayName?.trim()
    if (worktreeDisplayName && hostId) {
      try {
        await window.api.automations?.snapshotWorkspaceName?.({
          workspaceId: worktreeId,
          hostId,
          displayName: worktreeDisplayName
        })
      } catch (error) {
        // Why: snapshotting automation labels is best-effort; a stale preload/test harness must not block removal.
        console.warn('Failed to snapshot automation workspace name:', error)
      }
    }

    await tearDownRemovedWorktreeRendererState({
      set,
      get,
      worktreeId,
      hostId,
      requiredExecutionHostId,
      beforeRemoval,
      paired: pairedVmCleanup,
      catalogVersion: removalResult?.catalogVersion,
      confirmedDiscards: options?.confirmedDiscards
    })
    if (!samePairing() || !ownsBranchCleanup()) {
      if (get().deleteStateByWorktreeId[deleteStateKey] === deleteMark) {
        get().clearWorktreeDeleteState(worktreeId, hostId)
      }
      if (removalResult.preservedBranch) {
        removalResult = {
          ...removalResult,
          preservedBranch: { ...removalResult.preservedBranch, head: undefined }
        }
      }
    }
    const preservedBranch = removalResult?.preservedBranch
    const cleanup = branches.rememberPreservedBranchCleanup(
      worktreeId,
      preservedBranch,
      hostId,
      removalRoute,
      branchTarget
    )
    const branchCleanupOptions = {
      hostId: cleanup?.hostId,
      runtimeEnvironmentId: cleanup?.runtimeEnvironmentId,
      confirmation: cleanup ?? undefined
    }
    const autoDeletedBranch = await completePreservedBranchCleanup({
      get,
      worktreeId,
      removalResult,
      worktreeBeforeRemoval,
      branchCleanupOptions,
      suppressToast: options?.suppressPreservedBranchToast === true
    })
    if (samePairing()) {
      pruneHostedReviewLinkMutationGenerations([worktreeId])
    }
    archiveHook.warn(removalResult)
    const success = { ok: true as const, ...(canPruneScan ? { canPruneScan } : {}) }
    return preservedBranch && cleanup && !autoDeletedBranch
      ? { ...success, preservedBranch: { ...preservedBranch, cleanup } }
      : success
  }
}
