import type { RpcResultByMethod } from '../../../../../../shared/rpc-contract/rpc-result-by-method'
import type { WorktreeSlice } from '../worktree-slice-contract'
import { parseExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { toast } from 'sonner'
import { warnIfBranchRecovery } from './branch-recovery-toast'
import { runtimeRpcErrorData } from '@/runtime/rpc/calls/runtime-rpc-result'
import { callRuntimeRpc } from '../../../../runtime/rpc/calls/runtime-rpc-call'
import { runtimeTargetForWorkspaceOwner } from '@/lib/workspace/ownership/resolve-owner'
import { toRuntimeWorktreeSelector } from '../../../../runtime/rpc/targets/runtime-worktree-selector'
import {
  preservedBranchCleanupScopeKey,
  type PreservedBranchCleanup
} from '../../../../../../shared/git/branches/preserved-branch-cleanup'
import type { ForceDeleteWorktreeBranchResult } from '../../../../../../shared/worktree/create-types'

import {
  forgetPreservedBranchCleanup,
  hasPendingRemoval,
  preservedBranchRuntimeTargetByScope,
  type PreservedBranchRequest
} from './preserved-branch-cleanup-target'
import { ambiguousWorkspaceOwnerMessage } from '@/lib/workspace/ownership/duplicate-paired-servers'
import { notPendingMessage } from '../../../../../../shared/git/branches/preserved-branch-force-delete-refusal'
import {
  preservedBranchFailureDescription,
  preservedBranchFailureTitleNode
} from '@/components/sidebar/workspace-actions/deletion/preserved-branches/preserved-branch-failure-rows'
import {
  hostMultiplePendingMessage,
  PreservedBranchRendererRefusal,
  preservedBranchFailureCopy,
  toPreservedBranchForceDeleteFailure
} from './preserved-branch-force-delete-failure'
import type { AppStoreGet, AppStoreSet } from '../../../types'

function reportBranchRecovery(
  error: unknown,
  cleanup: PreservedBranchCleanup | undefined,
  failure: ReturnType<typeof toPreservedBranchForceDeleteFailure>
): boolean {
  const data = runtimeRpcErrorData(error)
  const status = 'branchRecovery' in data ? data.branchRecovery : undefined
  if (
    !cleanup?.expectedHead ||
    (status !== 'missing' && status !== 'restored' && status !== 'unconfirmed')
  ) {
    return false
  }
  // Never take a branch name or commit for the clipboard from a refusal.
  const reported = warnIfBranchRecovery(
    {
      branchName: cleanup.branchName,
      head: cleanup.expectedHead,
      status
    },
    cleanup,
    status === 'restored' ? preservedBranchFailureDescription(failure) : undefined
  )
  if (reported) {
    forgetPreservedBranchCleanup(cleanup)
  }
  return reported
}

export function createForceDeletePreservedBranch(
  _set: AppStoreSet,
  get: AppStoreGet
): WorktreeSlice['forceDeletePreservedBranch'] {
  return async (worktreeId, branchName, expectedHead, options) => {
    // Set only around the local invoke, so no other throw is read as Electron-wrapped.
    let awaitingElectronIpc = false
    let submitted: PreservedBranchCleanup | undefined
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
      const requestedCleanupKey = preservedBranchCleanupScopeKey(requestedCleanup)
      const exactRetainedTarget = preservedBranchRuntimeTargetByScope.get(requestedCleanupKey)
      const matchingRetainedTargets = exactRetainedTarget
        ? [exactRetainedTarget]
        : [...preservedBranchRuntimeTargetByScope.values()].filter(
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
      // A newer removal can reuse the same key while this call waits for compatibility.
      const retainedKey = retainedTarget
        ? preservedBranchCleanupScopeKey(retainedTarget.cleanup)
        : requestedCleanupKey
      const assertPending = () => {
        const current = preservedBranchRuntimeTargetByScope.get(retainedKey)
        if (
          current !== retainedTarget ||
          hasPendingRemoval(retainedKey) ||
          (current &&
            (current.cleanup.branchName !== branchName ||
              current.cleanup.expectedHead !== expectedHead)) ||
          (options?.confirmation && options.confirmation !== current?.cleanup) ||
          (!current && (options?.hostId || options?.runtimeEnvironmentId))
        ) {
          throw new PreservedBranchRendererRefusal(
            'cleanup_not_pending',
            notPendingMessage(branchName)
          )
        }
      }
      assertPending()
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
      if (selectorRuntimeId && !retainedTarget?.cleanupId) {
        throw new PreservedBranchRendererRefusal(
          'cleanup_not_pending',
          notPendingMessage(branchName)
        )
      }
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
      const runtimeOwner = selectorRuntimeId
        ? { runtimeId: selectorRuntimeId, cleanupId: retainedTarget?.cleanupId }
        : undefined
      submitted = retainedTarget?.cleanup ?? requestedCleanup
      let result: ForceDeleteWorktreeBranchResult
      if (target.kind === 'local') {
        awaitingElectronIpc = true
        const reply = await window.api.worktrees.forceDeletePreservedBranch(
          {
            supportsBranchRecovery: true,
            worktreeId,
            branchName,
            expectedHead,
            ...(runtimeOwner ? { runtimeOwner } : {}),
            ...(effectiveHostId ? { hostId: effectiveHostId } : {})
          },
          assertPending
        )
        awaitingElectronIpc = false
        if ('branchRecovery' in reply) {
          throw Object.assign(new Error(reply.message), { data: reply })
        }
        result = reply
      } else {
        const selector = toRuntimeWorktreeSelector(worktreeId)
        result = await callRuntimeRpc<RpcResultByMethod['worktree.forceDeleteBranch']>(
          target,
          'worktree.forceDeleteBranch',
          {
            worktree: runtimeOwner ? { selector, ...runtimeOwner } : selector,
            branchName,
            expectedHead,
            ...(effectiveHostId ? { hostId: effectiveHostId } : {})
          },
          { timeoutMs: 15_000, expectedEnvironmentRuntimeId, beforeSend: assertPending }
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
      if (reportBranchRecovery(err, submitted, failure)) {
        return { ...failure, refusalCode: null, recoveryReported: true }
      }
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
