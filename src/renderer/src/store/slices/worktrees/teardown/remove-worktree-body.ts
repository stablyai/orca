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
import {
  getRuntimeEnvironmentRevision,
  resolveContinuedRuntimeEnvironmentRevision
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { runtimeEnvironmentCapabilityProof } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { WORKTREE_REMOVE_HOST_QUALIFIED_RUNTIME_CAPABILITY } from '../../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { HostQualifiedRemovalStart } from './host-qualified-worktree-removal'
import {
  completeSameIdHostScopedRemoval,
  findWorktreeOnConfirmedHost,
  remoteHostCollisionError
} from './host-qualified-worktree-removal-completion'
import {
  resolveSameIdSurvivingHostId,
  prepareHostScopedRemovalCompletion
} from './host-qualified-worktree-row-removal'
import '../../../../../../shared/git/branches/preserved-branch-cleanup'
import { keepReplaced } from './worktree-delete-state'
import { pruneHostedReviewLinkMutationGenerations } from '../metadata/hosted-review-link-mutation'
import { rememberAuthoritativelyRemovedWorktrees } from '../listing/authoritative-worktree-removal-memory'
import { rememberPreservedBranchCleanup } from './preserved-branch-cleanup-target'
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
    if (!policy.forgetLocalOnly) {
      removalGenerationGuard?.assertCurrent()
    }
    // Why: forget-local clears Orca's records via local IPC regardless of host — the remote is gone or unreachable.
    const target = runtimeTargetForOwnerEnvironment(removalRoute?.runtimeEnvironmentId ?? null)
    const paired = target.kind === 'environment' && !policy.forgetLocalOnly
    const hasTwin = () =>
      sameIdSurvivingHostId != null ||
      resolveSameIdSurvivingHostId(get(), worktreeId, hostId ?? null) !== null
    const proof =
      paired && hasTwin()
        ? await runtimeEnvironmentCapabilityProof(
            target.environmentId,
            WORKTREE_REMOVE_HOST_QUALIFIED_RUNTIME_CAPABILITY,
            undefined,
            { wake: true }
          )
        : undefined
    if (
      proof &&
      (!requiredExecutionHostId ||
        !proof.supported ||
        proof.pairingRevision === undefined ||
        typeof proof.runtimeId !== 'string' ||
        !proof.runtimeId.trim())
    ) {
      throw remoteHostCollisionError()
    }
    const samePairing = () =>
      !paired ||
      !proof ||
      getRuntimeEnvironmentRevision(target.environmentId) ===
        resolveContinuedRuntimeEnvironmentRevision(target.environmentId, proof.pairingRevision)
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
        assertCurrent: () => {
          removalGenerationGuard?.assertCurrent(proof?.runtimeId)
          if (paired && !proof && hasTwin()) {
            throw remoteHostCollisionError()
          }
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
    }

    if (removalResult?.replacementCheckoutAtPath) {
      return keepReplaced(set, deleteStateKey, removalResult)
    }

    // The confirmed host finished, but these rows now belong to a different pairing.
    if (!samePairing()) {
      get().clearWorktreeDeleteState(worktreeId, hostId)
      return { ok: true }
    }

    const targetHostId = requiredExecutionHostId ?? hostId
    retireRemovedWorktreeCommitDrafts(worktreeId, targetHostId)
    beforeRemoval = retireWorktreeDraftOwners(beforeRemoval)

    if (!snapshotPruneHandledByLocalMain) {
      await recordRemovedWorktreeSnapshotPrune({
        worktreeId,
        hostId,
        snapshotPruneBatchId: options?.snapshotPruneBatchId
      })
    }

    // Same-ID survivor keeps shared surfaces; remove only confirmed host row, but still clean its unshared VM (completeSameIdHostScopedRemoval).
    if (requiredExecutionHostId) {
      const currentSameIdSurvivingHostId = resolveSameIdSurvivingHostId(
        get(),
        worktreeId,
        requiredExecutionHostId,
        options?.ignoreWorkspaceCleanupScanSurvivors === true
      )
      const confirmedSurvivingHostId = currentSameIdSurvivingHostId ?? sameIdSurvivingHostId
      if (confirmedSurvivingHostId) {
        const sameIdStillSurvives = prepareHostScopedRemovalCompletion(
          set,
          worktreeId,
          requiredExecutionHostId,
          confirmedSurvivingHostId,
          options?.ignoreWorkspaceCleanupScanSurvivors === true
        )
        if (sameIdStillSurvives) {
          const scopedResult = await completeSameIdHostScopedRemoval({
            set,
            get,
            worktreeId,
            requiredExecutionHostId,
            removalResult,
            removalRoute,
            target,
            worktreeBeforeRemoval,
            suppressPreservedBranchToast: options?.suppressPreservedBranchToast === true,
            rowAlreadyDropped: true
          })
          archiveHook.warn(removalResult)
          return scopedResult
        }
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
      catalogVersion: removalResult?.catalogVersion,
      confirmedDiscards: options?.confirmedDiscards
    })
    const preservedBranch = removalResult?.preservedBranch
    const cleanup = rememberPreservedBranchCleanup(
      worktreeId,
      preservedBranch,
      hostId,
      removalRoute,
      target
    )
    const branchCleanupOptions = {
      ...(hostId ? { hostId } : {}),
      ...(removalRoute?.runtimeEnvironmentId
        ? { runtimeEnvironmentId: removalRoute.runtimeEnvironmentId }
        : {})
    }
    const autoDeletedBranch = await completePreservedBranchCleanup({
      get,
      worktreeId,
      removalResult,
      worktreeBeforeRemoval,
      branchCleanupOptions,
      suppressToast: options?.suppressPreservedBranchToast === true
    })
    pruneHostedReviewLinkMutationGenerations([worktreeId])
    archiveHook.warn(removalResult)
    return preservedBranch && cleanup && !autoDeletedBranch
      ? {
          ok: true as const,
          preservedBranch: {
            ...preservedBranch,
            ...(cleanup.hostId ? { hostId: cleanup.hostId } : {}),
            ...(cleanup.runtimeEnvironmentId
              ? { runtimeEnvironmentId: cleanup.runtimeEnvironmentId }
              : {})
          }
        }
      : { ok: true as const }
  }
}
