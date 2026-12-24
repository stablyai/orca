import { getWorktreeRemovalHostChangedError } from '../listing/worktree-slice-constants'
import { differentCheckoutAtPathError } from '../../../../../../shared/worktree/removal/removal'
import { getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'
import { parseExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { runtimeTargetForOwnerEnvironment } from '../../../../runtime/rpc/targets/runtime-client-target'
import { forgetHugeRepoWarningDismissalsForWorktrees } from '@/lib/source-control/warnings/source-control-huge-repo-warning-dismissals'
import { forgetWorktreeSleepIntent } from '@/lib/workspace/sleep/worktree-sleep-intent'
import {
  resolveWorktreeOperationRouteResult,
  resolveWorktreeOperationRouteResultForHost
} from '@/lib/workspace/ownership/worktree-operation-route'
import { refreshRuntimeEnvironmentCatalog } from '@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { HostQualifiedRemovalStart } from './host-qualified-worktree-removal'
import {
  capturePairedRemoval,
  completeSameIdHostScopedRemoval,
  captureRemovalCheckout,
  completeRemovalBranch,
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
import { prepareWorktreeArchiveHookRemoval } from './archive-hook-warning-toast'
import type { WorktreeSlice } from '../worktree-slice-contract'
import type { WorktreeDeleteState } from './worktree-delete-state-types'
import type { RemoveWorktreeResult } from '../../../../../../shared/worktree/create-types'
import type { AppStoreGet, AppStoreSet } from '../../../types'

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
  set: AppStoreSet,
  get: AppStoreGet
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

    const completionHostId = requiredExecutionHostId ?? hostId ?? null
    const runtimeEnvironmentId = removalRoute?.runtimeEnvironmentId
    const checkout = captureRemovalCheckout(get, worktreeId, completionHostId, runtimeEnvironmentId)
    let beforeRemoval = captureWorktreeStateBeforeRemoval(get(), worktreeId, hostId)
    // Why: forget-local clears Orca's records via local IPC regardless of host — the remote is gone or unreachable.
    const target = runtimeTargetForOwnerEnvironment(runtimeEnvironmentId ?? null)
    const paired = target.kind === 'environment' && !policy.forgetLocalOnly
    const ignoreScan = options?.ignoreWorkspaceCleanupScanSurvivors === true
    const hasTwin = (skipScan = false) =>
      sameIdSurvivingHostId != null ||
      resolveSameIdSurvivingHostId(get(), worktreeId, completionHostId, skipScan) !== null
    const original = paired
      ? await capturePairedRemoval(get, target, requiredExecutionHostId, checkout, hasTwin())
      : undefined
    const { proof, samePairing = () => true } = original ?? {}
    const branch = branches.captureBranchOwner(target, proof?.runtimeId)
    if (!policy.forgetLocalOnly) {
      removalGenerationGuard?.assertCurrent(proof?.runtimeId)
    }
    const canFinish = original?.canPruneScan ?? samePairing
    const checkoutReplaced = () => canFinish() && checkout.instanceChanged()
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
          if (paired && checkout.worktreeBeforeRemoval && checkout.instanceChanged()) {
            throw differentCheckoutAtPathError(checkout.worktreeBeforeRemoval.path)
          }
          if (!samePairing()) {
            throw new Error(getWorktreeRemovalHostChangedError())
          }
          if ((paired && !proof && hasTwin()) || !branchCleanup.current()) {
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

    if (original?.awaitingIdentity()) {
      await refreshRuntimeEnvironmentCatalog()
    }
    const finish = async () => {
      const kept = removalResult?.replacementCheckoutAtPath || checkoutReplaced()
      const preservedBranch = await completeRemovalBranch({
        ownsBranchCleanup,
        get,
        worktreeId,
        hostId: completionHostId ?? undefined,
        removalRoute,
        removalResult,
        worktreeBeforeRemoval: checkout.worktreeBeforeRemoval,
        target: branch?.target(removalResult?.preservedBranchRuntimeId) ?? target,
        canDelete: () => {
          if (!ownsBranchCleanup() || !samePairing() || removalResult?.replacementCheckoutAtPath) {
            return false
          }
          return !checkoutReplaced() || (!!original && checkout.allowsBranchDelete(removalResult))
        },
        suppressPreservedBranchToast: options?.suppressPreservedBranchToast === true
      })
      archiveHook.warn(removalResult)
      const result =
        kept || checkoutReplaced()
          ? keepReplaced(set, deleteStateKey, deleteMark, removalResult ?? {})
          : { ok: true as const, ...(original ? { canPruneScan: original.canPruneScan } : {}) }
      return preservedBranch ? { ...result, preservedBranch } : result
    }
    if (removalResult?.replacementCheckoutAtPath || checkoutReplaced()) {
      return finish()
    }

    if (samePairing()) {
      retireRemovedWorktreeCommitDrafts(worktreeId, requiredExecutionHostId ?? hostId)
      beforeRemoval = retireWorktreeDraftOwners(beforeRemoval)
    }

    // A replacement's scan can already own these IDs. Leave stale cached rows to its next scan.
    if (!snapshotPruneHandledByLocalMain && samePairing()) {
      await recordRemovedWorktreeSnapshotPrune({
        pairing:
          original && target.kind === 'environment'
            ? { environmentId: target.environmentId, revision: original.revision() }
            : undefined,
        worktreeId,
        hostId,
        snapshotPruneBatchId: options?.snapshotPruneBatchId
      })
    }

    if (checkoutReplaced()) {
      return finish()
    }
    let keptTwin = false
    const preserveTwin = () =>
      (keptTwin ||= prepareHostScopedRemovalCompletion(
        set,
        get,
        worktreeId,
        completionHostId,
        sameIdSurvivingHostId,
        ignoreScan,
        { key: deleteStateKey, mark: deleteMark, via: runtimeEnvironmentId }
      ))
    // A new pairing can own the same IDs by now. Finish the old deletion without touching its successor.
    if (completionHostId) {
      const detached = !samePairing()
      if (detached && get().deleteStateByWorktreeId[deleteStateKey] === deleteMark) {
        get().clearWorktreeDeleteState(deleteStateKey)
      }
      if (detached || preserveTwin()) {
        await completeSameIdHostScopedRemoval({
          set,
          get,
          worktreeId,
          requiredExecutionHostId: completionHostId,
          removalResult,
          paired: original?.vmCleanup,
          samePairing
        })
        return finish()
      }
    }

    // Why: invalidate stale probes once deletion is authoritative, so an old toast can't mutate a same-path replacement.
    forgetHugeRepoWarningDismissalsForWorktrees([worktreeId])
    forgetWorktreeSleepIntent(worktreeId)
    // Record unreachable forget-local removal to fence in-flight metadata reads; disconnected polls cannot correct resurrection.
    if (hostId && parseExecutionHostId(hostId)?.kind === 'ssh') {
      rememberAuthoritativelyRemovedWorktrees(hostId, [worktreeId])
    }

    const worktreeDisplayName = checkout.worktreeBeforeRemoval?.displayName?.trim()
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
      hasTwin: () => hasTwin(ignoreScan),
      preserveTwin,
      checkoutReplaced,
      canFinish,
      paired: original?.vmCleanup,
      catalogVersion: removalResult?.catalogVersion,
      confirmedDiscards: options?.confirmedDiscards
    })
    if (!samePairing() && get().deleteStateByWorktreeId[deleteStateKey] === deleteMark) {
      get().clearWorktreeDeleteState(deleteStateKey)
    }
    if (!keptTwin && canFinish() && !checkoutReplaced()) {
      pruneHostedReviewLinkMutationGenerations([worktreeId])
    }
    return finish()
  }
}
