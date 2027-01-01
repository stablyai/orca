import { getWorktreeRemovalHostChangedError } from '../listing/worktree-slice-constants'
import { differentCheckoutAtPathError } from '#shared/worktree/removal/removal'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import { runtimeTargetForOwnerEnvironment } from '../../../../runtime/rpc/targets/runtime-client-target'
import { forgetHugeRepoWarningDismissalsForWorktrees } from '@/lib/source-control/warnings/source-control-huge-repo-warning-dismissals'
import { forgetWorktreeSleepIntent } from '@/lib/workspace/sleep/worktree-sleep-intent'
import {
  resolveWorktreeOperationRouteResult,
  resolveWorktreeOperationRouteResultForHost
} from '@/lib/workspace/ownership/worktree-operation-route'
import { refreshRuntimeEnvironmentCatalog } from '@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh'
import { shouldFallbackToForgetLocal } from './host-qualified-worktree-removal'
import {
  capturePairedRemoval,
  completeSameIdHostScopedRemoval,
  captureRemovalCheckout,
  completeRemovalBranch,
  remoteHostCollisionError
} from './host-qualified-worktree-removal-completion'
import { hasRemovalTwin, preserveRemovalTwin } from './unstamped-orphan-forget-completion'
import { keepReplaced } from './worktree-delete-state'
import { pruneHostedReviewLinkMutationGenerations } from '../metadata/hosted-review-link-mutation'
import { rememberAuthoritativelyRemovedWorktrees } from '../listing/authoritative-worktree-removal-memory'
import * as branches from './preserved-branch-cleanup-target'
import { recordRemovedWorktreeSnapshotPrune } from './removed-worktree-snapshot-prune'
import { retireRemovedWorktreeCommitDrafts } from '@/lib/source-control/drafts/source-control-commit-draft-session'
import { forgetRemovedWorktreeContent } from './removed-workspace-kept-content'
import { dispatchWorktreeRemoval } from './dispatch-worktree-removal'
import { tearDownRemovedWorktreeRendererState } from './removed-worktree-renderer-teardown'
import {
  captureWorktreeStateBeforeRemoval,
  retireWorktreeDraftOwners
} from './worktree-state-before-removal'
import { prepareWorktreeArchiveHookRemoval } from './archive-hook-warning-toast'
import {
  rememberHostUnreadableRefusal,
  unreadableArchiveKey
} from '@/runtime/repo-hooks/unreadable-archive-refusal'
import { isWorktreeRemovalReplyLost } from './host-worktree-removal-state'
import {
  assertDeleteGuard,
  markHostError,
  resolveArchiveDisposition
} from '@/diagnostics/telemetry/workflow-outcomes'
import type { CompleteWorktreeRemoval } from './remove-worktree'
import type { RemoveWorktreeResult } from '#shared/worktree/create-types'
import { errorMessage } from '#shared/errors/error-message'
import type { AppStoreGet, AppStoreSet } from '../../../types'

export function createCompleteWorktreeRemoval(
  set: AppStoreSet,
  get: AppStoreGet
): CompleteWorktreeRemoval {
  return async ({
    worktreeId,
    shownCheckoutId,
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
  }) => {
    const setOut = (p: Partial<NonNullable<typeof outcome>>) => outcome && Object.assign(outcome, p)
    const repoId = getRepoIdFromWorktreeId(worktreeId)
    const completionHostId = requiredExecutionHostId ?? hostId ?? null
    const runtimeEnvironmentId = removalRoute?.runtimeEnvironmentId
    const captureCheckout = () =>
      captureRemovalCheckout(get, worktreeId, completionHostId, runtimeEnvironmentId)
    // Captured before the question, so its answer cannot approve a replacement.
    const confirmedCheckout = captureCheckout()
    const refusalKey = unreadableArchiveKey(
      confirmedCheckout.worktreeBeforeRemoval ?? { id: worktreeId, hostId }
    )
    // forget-local touches no remote/archive hooks; read current trust so concurrent same-repo deletes share one approval.
    const archiveHook = await prepareWorktreeArchiveHookRemoval(
      get,
      repoId,
      hostId,
      policy.forgetLocalOnly,
      runtimeEnvironmentId,
      options?.requireMissingCheckout || options?.allowFailedArchiveHook ? undefined : refusalKey
    )
    setOut({ phase: 'removal_dispatch' })

    const checkout = captureCheckout()
    let beforeRemoval = captureWorktreeStateBeforeRemoval(get(), worktreeId, hostId)
    // Why: forget-local clears Orca's records via local IPC regardless of host — the remote is gone or unreachable.
    const target = runtimeTargetForOwnerEnvironment(runtimeEnvironmentId ?? null)
    const paired = target.kind === 'environment' && !policy.forgetLocalOnly
    const ignoreScan = options?.ignoreWorkspaceCleanupScanSurvivors === true
    const twin = {
      worktreeId,
      completionHostId,
      sameIdSurvivingHostId,
      forgetLocalOnly: policy.forgetLocalOnly
    }
    const hasTwin = (ignore = false) => hasRemovalTwin(get(), { ...twin, ignoreScan: ignore })
    const original = paired
      ? await capturePairedRemoval(get, target, requiredExecutionHostId, checkout, hasTwin()).catch(
          (err) => {
            throw markHostError(outcome, err, remoteHostCollisionError)
          }
        )
      : undefined
    const { proof, samePairing = () => true } = original ?? {}
    const branch = branches.captureBranchOwner(target, proof?.runtimeId)
    if (!policy.forgetLocalOnly) {
      assertDeleteGuard(removalGenerationGuard, outcome, proof?.runtimeId)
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
        approvedArchiveHash: archiveHook.approvedArchiveHash,
        shownCheckoutId,
        get,
        target,
        options: policy.options,
        proof,
        recordRuntime: branch?.recordRuntime,
        onRefused: () => branchCleanup.claim?.refuse(),
        assertCurrent: () => {
          assertDeleteGuard(removalGenerationGuard, outcome, proof?.runtimeId)
          if (confirmedCheckout.worktreeBeforeRemoval && confirmedCheckout.instanceChanged()) {
            throw differentCheckoutAtPathError(confirmedCheckout.worktreeBeforeRemoval.path)
          }
          if (paired && checkout.worktreeBeforeRemoval && checkout.instanceChanged()) {
            throw differentCheckoutAtPathError(checkout.worktreeBeforeRemoval.path)
          }
          if (!samePairing()) {
            throw markHostError(outcome, new Error(getWorktreeRemovalHostChangedError()))
          }
          if ((paired && !proof && hasTwin()) || !branchCleanup.current()) {
            throw markHostError(outcome, remoteHostCollisionError())
          }
          branchCleanup.claim ??= branches.suspendPreservedBranchCleanup(branchCleanup.scope)
        }
      })
    } catch (error) {
      if (
        shouldFallbackToForgetLocal({
          error,
          repoId,
          paired,
          samePairing,
          proofRuntimeId: proof?.runtimeId,
          targetKind: target.kind,
          forgetLocalOnly: policy.forgetLocalOnly,
          requireMissingCheckout: Boolean(policy.options?.requireMissingCheckout)
        })
      ) {
        // Missing means stale mirror; ambiguous or changed ownership must fail closed.
        const currentResolution = requiredExecutionHostId
          ? resolveWorktreeOperationRouteResultForHost(get(), worktreeId, requiredExecutionHostId)
          : resolveWorktreeOperationRouteResult(get(), worktreeId)
        if (currentResolution.kind === 'ambiguous') {
          throw markHostError(outcome, error)
        }
        if (currentResolution.kind === 'resolved') {
          assertDeleteGuard(removalGenerationGuard, outcome)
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
          setOut({ mirrorOnly: true })
        } catch (fallbackError) {
          // Preserve the remote verdict as fallback failure context.
          throw new Error(errorMessage(fallbackError), { cause: error })
        }
      } else {
        if (!outcome?.hostSelection && isWorktreeRemovalReplyLost(error)) {
          setOut({ replyLost: true })
        }
        rememberHostUnreadableRefusal(refusalKey, error)
        throw error
      }
    } finally {
      branchCleanup.claim?.release()
    }
    resolveArchiveDisposition(removalResult, false, outcome)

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
      resolveArchiveDisposition(removalResult, archiveHook.warn(removalResult), outcome)
      const result =
        kept || checkoutReplaced()
          ? keepReplaced(set, deleteStateKey, deleteMark, removalResult ?? {})
          : { ok: true as const, ...(original ? { canPruneScan: original.canPruneScan } : {}) }
      return preservedBranch ? { ...result, preservedBranch } : result
    }
    if (removalResult?.replacementCheckoutAtPath || checkoutReplaced()) {
      return finish()
    }
    setOut({ phase: 'local_cleanup' })

    if (samePairing() && !(policy.forgetLocalOnly && !completionHostId && hasTwin())) {
      const nested = options?.approvedNestedWorktrees
      forgetRemovedWorktreeContent(runtimeEnvironmentId, worktreeId, nested)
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
      (keptTwin ||= preserveRemovalTwin(set, get, {
        ...twin,
        ignoreScan,
        originalRow: checkout.worktreeBeforeRemoval,
        pending: { key: deleteStateKey, mark: deleteMark, via: runtimeEnvironmentId }
      }))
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
          samePairing,
          skipEphemeralVmCleanup: policy.forgetLocalOnly
        })
        return finish()
      }
    } else if (policy.forgetLocalOnly && preserveTwin()) {
      return finish()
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
      confirmedDiscards: options?.confirmedDiscards,
      skipEphemeralVmCleanup: policy.forgetLocalOnly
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
