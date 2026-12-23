import type { WorktreeSlice } from '../worktree-slice-contract'
import { parseExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { WorktreeSliceGet, WorktreeSliceSet } from '../listing/worktree-slice-types'
import { toast } from 'sonner'
import { callRuntimeRpc } from '../../../../runtime/rpc/calls/runtime-rpc-call'
import { runtimeTargetForWorkspaceOwner } from '@/lib/workspace/ownership/resolve-owner'
import { toRuntimeWorktreeSelector } from '../../../../runtime/rpc/targets/runtime-worktree-selector'
import {
  preservedBranchCleanupKey,
  type PreservedBranchCleanup
} from '../../../../../../shared/git/branches/preserved-branch-cleanup'
import type { ForceDeleteWorktreeBranchResult } from '../../../../../../shared/worktree/create-types'

import {
  forgetPreservedBranchCleanup,
  preservedBranchRuntimeTargetByCleanupKey,
  type PreservedBranchRequest
} from './preserved-branch-cleanup-target'
import { ambiguousWorkspaceOwnerMessage } from '@/lib/workspace/ownership/duplicate-paired-servers'
import { notPendingMessage } from '../../../../../../shared/git/branches/preserved-branch-force-delete-refusal'
import {
  preservedBranchFailureDescription,
  preservedBranchFailureTitleNode
} from '@/components/sidebar/workspace-actions/deletion/preserved-branch-failure-rows'
import {
  hostMultiplePendingMessage,
  PreservedBranchRendererRefusal,
  preservedBranchFailureCopy,
  toPreservedBranchForceDeleteFailure
} from './preserved-branch-force-delete-failure'

export function createForceDeletePreservedBranch(
  _set: WorktreeSliceSet,
  get: WorktreeSliceGet
): WorktreeSlice['forceDeletePreservedBranch'] {
  return async (worktreeId, branchName, expectedHead, options) => {
    // Set only around the local invoke, so no other throw is read as Electron-wrapped.
    let awaitingElectronIpc = false
    try {
      const requestedCleanup: PreservedBranchCleanup = {
        worktreeId,
        branchName,
        expectedHead,
        ...(options?.hostId ? { hostId: options.hostId } : {}),
        ...(options?.runtimeEnvironmentId
          ? { runtimeEnvironmentId: options.runtimeEnvironmentId }
          : {})
      }
      const requestedCleanupKey = preservedBranchCleanupKey(requestedCleanup)
      const exactRetainedTarget = preservedBranchRuntimeTargetByCleanupKey.get(requestedCleanupKey)
      const matchingRetainedTargets = exactRetainedTarget
        ? [exactRetainedTarget]
        : [...preservedBranchRuntimeTargetByCleanupKey.values()].filter(
            ({ cleanup }) =>
              cleanup.worktreeId === worktreeId &&
              cleanup.branchName === branchName &&
              cleanup.expectedHead === expectedHead
          )
      const retainedTarget =
        exactRetainedTarget ??
        (options?.hostId || options?.runtimeEnvironmentId || matchingRetainedTargets.length !== 1
          ? undefined
          : matchingRetainedTargets[0])
      // Two removals can share every field in the key, even on different machines.
      if (
        (options?.confirmation && options.confirmation !== retainedTarget?.cleanup) ||
        ((options?.hostId || options?.runtimeEnvironmentId) && !retainedTarget)
      ) {
        throw new PreservedBranchRendererRefusal(
          'cleanup_not_pending',
          notPendingMessage(branchName)
        )
      }
      // Ambiguous routes could delete another host’s branch. Localize this toast; keep the earlier main-mirroring throw verbatim (orca-runtime.ts, ipc/worktrees.ts).
      if (!retainedTarget && matchingRetainedTargets.length > 1) {
        throw new PreservedBranchRendererRefusal(
          'host_multiple_pending',
          hostMultiplePendingMessage(branchName)
        )
      }
      const cleanupHostId = options?.hostId ?? retainedTarget?.cleanup.hostId
      // Why: the removed row no longer records its nested HUB owner, so retain the deletion-time route.
      const retained = retainedTarget?.target
      const request: Partial<PreservedBranchRequest> =
        typeof retained === 'function' ? retained() : { target: retained }
      const { target: saved, expectedEnvironmentRuntimeId, selectorRuntimeId } = request
      const target = saved ?? runtimeTargetForWorkspaceOwner(get(), { workspaceId: worktreeId })
      if (!target) {
        throw new Error(ambiguousWorkspaceOwnerMessage(get(), worktreeId))
      }
      const parsedCleanupHost = parseExecutionHostId(cleanupHostId)
      const effectiveHostId =
        target.kind === 'environment' &&
        parsedCleanupHost?.kind === 'runtime' &&
        parsedCleanupHost.environmentId === target.environmentId
          ? undefined
          : cleanupHostId
      let result: ForceDeleteWorktreeBranchResult
      if (target.kind === 'local') {
        awaitingElectronIpc = true
        result = await window.api.worktrees.forceDeletePreservedBranch({
          worktreeId,
          branchName,
          expectedHead,
          ...(effectiveHostId ? { hostId: effectiveHostId } : {})
        })
        awaitingElectronIpc = false
      } else {
        const selector = toRuntimeWorktreeSelector(worktreeId)
        result = await callRuntimeRpc<ForceDeleteWorktreeBranchResult>(
          target,
          'worktree.forceDeleteBranch',
          {
            worktree: selectorRuntimeId ? { selector, runtimeId: selectorRuntimeId } : selector,
            branchName,
            expectedHead,
            ...(effectiveHostId ? { hostId: effectiveHostId } : {})
          },
          { timeoutMs: 15_000, expectedEnvironmentRuntimeId }
        )
      }
      if (retainedTarget) {
        forgetPreservedBranchCleanup(retainedTarget.cleanup)
      }
      return { ok: true as const, ...result }
    } catch (err) {
      const failure = toPreservedBranchForceDeleteFailure(err, branchName, {
        fromElectronIpc: awaitingElectronIpc
      })
      if (options?.suppressToast !== true) {
        toast.error(preservedBranchFailureTitleNode(branchName), {
          description: preservedBranchFailureDescription(failure),
          // Stays until dismissed so keyboard and screen reader users can reach Details.
          ...(preservedBranchFailureCopy(failure).detail !== undefined
            ? { duration: Infinity, dismissible: true }
            : {})
        })
      }
      return failure
    }
  }
}
