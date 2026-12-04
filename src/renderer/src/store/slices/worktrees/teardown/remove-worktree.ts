import { getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'
import { parseExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { ensureHooksApproved } from '@/runtime/repo-hooks/ensure-hooks-confirmed'
import { findHookRepo } from '@/runtime/repo-hooks/hook-owner-resolution'
import type { HookTrustApproval } from '@/runtime/repo-hooks/hook-script-confirmation'
import { runtimeTargetForOwnerEnvironment } from '../../../../runtime/rpc/targets/runtime-client-target'
import { forgetHugeRepoWarningDismissalsForWorktrees } from '@/lib/source-control/warnings/source-control-huge-repo-warning-dismissals'
import { forgetWorktreeSleepIntent } from '@/lib/workspace/sleep/worktree-sleep-intent'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { isArchiveHookRemovalError } from '../../../../../../shared/worktree/removal/archive-hook-removal-gate'
import {
  resolveWorktreeOperationRouteResult,
  resolveWorktreeOperationRouteResultForHost
} from '@/lib/workspace/ownership/worktree-operation-route'
import {
  beginHostQualifiedRemoval,
  completeSameIdHostScopedRemoval,
  findWorktreeOnConfirmedHost,
  refuseUnprovableRemoteHostRouting
} from './host-qualified-worktree-removal'
import {
  resolveSameIdSurvivingHostId,
  prepareHostScopedRemovalCompletion
} from './host-qualified-worktree-row-removal'
import {
  classifyWorktreeForceDeleteReason,
  getLockedWorktreeRemovalReason,
  isLockedWorktreeRemovalError
} from '../../../../../../shared/worktree/removal/removal'
import '../../../../../../shared/git/branches/preserved-branch-cleanup'
import { getWorktreeDeleteStateKey, keepReplaced } from './worktree-delete-state'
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
import { resolveWorktreeRemovalPreference } from './worktree-removal-preference'
import { completePreservedBranchCleanup } from './complete-preserved-branch-cleanup'
import {
  buildOpenProjectHooksAction,
  hasEffectiveLocalArchiveScript,
  warnIfArchiveHookDidNotRun
} from './archive-hook-warning-toast'
import type { WorktreeSlice } from '../worktree-slice-contract'
import type { WorktreeSliceGet, WorktreeSliceSet } from '../listing/worktree-slice-types'
import type { RemoveWorktreeResult } from '../../../../../../shared/worktree/create-types'

export function createRemoveWorktree(
  set: WorktreeSliceSet,
  get: WorktreeSliceGet
): WorktreeSlice['removeWorktree'] {
  return async (removalTarget, force, options) => {
    const worktreeId = removalTarget.id
    const policy = resolveWorktreeRemovalPreference(get().settings, force, options)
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
      const repoId = getRepoIdFromWorktreeId(worktreeId)
      // forget-local touches no remote/archive hooks; read current trust so concurrent same-repo deletes share one approval.
      const archiveApproval: HookTrustApproval = policy.forgetLocalOnly
        ? { decision: 'skip' }
        : await ensureHooksApproved(
            get,
            repoId,
            'archive',
            hostId,
            removalRoute?.runtimeEnvironmentId
          )
      const skipArchive = archiveApproval.decision === 'skip'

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
      const unprovableRemoteRouting = policy.forgetLocalOnly
        ? null
        : refuseUnprovableRemoteHostRouting(get, worktreeId, target.kind)
      if (unprovableRemoteRouting) {
        throw new Error(unprovableRemoteRouting)
      }
      let removalResult: RemoveWorktreeResult
      let snapshotPruneHandledByLocalMain = policy.forgetLocalOnly || target.kind === 'local'
      try {
        removalResult = await dispatchWorktreeRemoval({
          worktreeId,
          hostId,
          force: policy.force,
          skipArchive,
          get,
          target,
          options: policy.options,
          assertCurrent: () => removalGenerationGuard?.assertCurrent()
        })
      } catch (error) {
        if (
          !policy.forgetLocalOnly &&
          target.kind !== 'local' &&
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
        return keepReplaced(set, deleteStateKey)
      }

      const warnArchiveHookIfNeeded = (): void => {
        const repo = findHookRepo(get(), repoId, hostId)
        warnIfArchiveHookDidNotRun({
          forgetLocalOnly: policy.forgetLocalOnly,
          archiveApproval,
          removalResult,
          hasLocalArchiveScript: hasEffectiveLocalArchiveScript(repo?.hookSettings),
          onOpenProjectHooks: buildOpenProjectHooksAction(get, repoId, hostId)
        })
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
            warnArchiveHookIfNeeded()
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
      warnArchiveHookIfNeeded()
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
    } catch (err) {
      // Why: git refusing a non-force delete for dirty/untracked files is a handled user decision, not an app error.
      console.warn('Failed to remove worktree:', err)
      // Strip IPC/channel wrappers so the user-facing refusal leads the toast.
      const error = readIpcErrorDetail(err) ?? (err instanceof Error ? err.message : String(err))
      const forceDeleteReason = classifyWorktreeForceDeleteReason(
        error,
        policy.force,
        policy.options?.allowUnverifiedPtyStop === true
      )
      const locked = isLockedWorktreeRemovalError(error)
      // Only archive-hook refusal can be retried via waiver rather than state repair; expose that toast choice (#19334).
      const canWaiveArchiveHook = isArchiveHookRemovalError(error)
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
            ...(locked ? { lockReason: getLockedWorktreeRemovalReason(error) } : {})
          }
        }
      }))
      return { ok: false as const, error }
    }
  }
}
