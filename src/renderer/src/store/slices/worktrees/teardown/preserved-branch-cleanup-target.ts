import { runtimeEnvironmentPairingId } from '@/runtime/hosts/teammate-views/teammate-view-environment'
import {
  captureRuntimeEnvironmentMachine,
  getRuntimeEnvironmentRegistration
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { runtimeEnvironmentPairingChangedError } from '@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh'
import { captureRuntimeTargetPairing } from '@/runtime/rpc/environment-revisions/runtime-target-pairing'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { RemoveWorktreeResult } from '../../../../../../shared/worktree/create-types'
import type { WorktreeOperationRoute } from '@/lib/workspace/ownership/worktree-operation-route'
import { preservedBranchCleanupScopeKey } from '../../../../../../shared/git/branches/preserved-branch-cleanup'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { PreservedBranchCleanup } from '../../../../../../shared/git/branches/preserved-branch-cleanup'

export type PreservedBranchRequest = {
  target: RuntimeClientTarget
  expectedEnvironmentRuntimeId?: string
  selectorRuntimeId?: string
}
export type PreservedBranchTarget = RuntimeClientTarget | (() => PreservedBranchRequest)

// A branch confirmation is a new call. Only the removing runtime may use renewed credentials.
export function captureBranchOwner(target: RuntimeClientTarget, runtimeId?: string) {
  // The web preload serves the paired server through the local API.
  if (target.kind === 'local') {
    return { target: (selectorRuntimeId?: string) => () => ({ target, selectorRuntimeId }) }
  }
  const id = runtimeEnvironmentPairingId(target.environmentId)
  if (!id) {
    return undefined
  }
  const machine = captureRuntimeEnvironmentMachine(id)
  const proven = getRuntimeEnvironmentRegistration(id)
    ? machine.isProven
    : captureRuntimeTargetPairing(target).isCurrent
  const assertCurrent = () => {
    if (!proven() || !runtimeId?.trim()) {
      throw runtimeEnvironmentPairingChangedError()
    }
  }
  return {
    recordRuntime: (answer: string | undefined) => {
      runtimeId ??= answer
    },
    target: (selectorRuntimeId?: string) => (): PreservedBranchRequest => {
      assertCurrent()
      if (selectorRuntimeId !== undefined && selectorRuntimeId !== runtimeId) {
        throw runtimeEnvironmentPairingChangedError()
      }
      return {
        target: captureRuntimeTargetPairing(target, undefined, assertCurrent).target,
        expectedEnvironmentRuntimeId: runtimeId,
        selectorRuntimeId
      }
    }
  }
}

export const preservedBranchRuntimeTargetByScope = new Map<
  string,
  {
    cleanup: PreservedBranchCleanup
    target: PreservedBranchTarget
    cleanupId?: string
    suspensions?: number
  }
>()

export function suspendPreservedBranchCleanup(scope: string) {
  const previous = preservedBranchRuntimeTargetByScope.get(scope)
  if (!previous) {
    return undefined
  }
  previous.suspensions = (previous.suspensions ?? 0) + 1
  let refused = false
  return {
    refuse: () => {
      refused = true
    },
    release: () => {
      if (preservedBranchRuntimeTargetByScope.get(scope) !== previous) {
        return
      }
      // Only a definite refusal from every overlapping attempt leaves the confirmation active.
      if (refused) {
        previous.suspensions = (previous.suspensions ?? 1) - 1
      } else {
        preservedBranchRuntimeTargetByScope.delete(scope)
      }
    }
  }
}

export function rememberPreservedBranchCleanup(
  worktreeId: string,
  preservedBranch: RemoveWorktreeResult['preservedBranch'],
  hostId: ExecutionHostId | undefined,
  removalRoute: WorktreeOperationRoute | null,
  target: PreservedBranchTarget
): PreservedBranchCleanup | null {
  const cleanup = preservedBranch
    ? {
        worktreeId,
        branchName: preservedBranch.branchName,
        expectedHead: preservedBranch.head,
        ...(hostId ? { hostId } : {}),
        ...(removalRoute?.runtimeEnvironmentId
          ? { runtimeEnvironmentId: removalRoute.runtimeEnvironmentId }
          : {})
      }
    : null
  if (cleanup?.expectedHead) {
    preservedBranchRuntimeTargetByScope.set(preservedBranchCleanupScopeKey(cleanup), {
      cleanup,
      cleanupId: preservedBranch?.cleanupId,
      target
    })
  }
  return cleanup
}

export function forgetPreservedBranchCleanup(cleanup: PreservedBranchCleanup): void {
  const key = preservedBranchCleanupScopeKey(cleanup)
  if (preservedBranchRuntimeTargetByScope.get(key)?.cleanup === cleanup) {
    preservedBranchRuntimeTargetByScope.delete(key)
  }
}
