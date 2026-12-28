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

type BranchReceipt = {
  cleanup: PreservedBranchCleanup
  target: PreservedBranchTarget
  cleanupId?: string
}
export const preservedBranchRuntimeTargetByScope = new Map<string, BranchReceipt>()

type PendingRemovals = { issued: number; settled: number; active: number; pending: Set<number> }
const removals = new Map<string, PendingRemovals>()

export function hasPendingRemoval(scope: string): boolean {
  return !!removals.get(scope)?.pending.size
}

export function suspendPreservedBranchCleanup(scope: string) {
  const group = removals.get(scope) ?? {
    issued: 0,
    settled: 0,
    active: 0,
    pending: new Set<number>()
  }
  removals.set(scope, group)
  const id = ++group.issued
  group.active++
  group.pending.add(id)
  let refused = false
  return {
    owns: () => group.settled === id,
    refuse: () => {
      refused = true
    },
    release: () => {
      group.pending.delete(id)
      // A refused overlap never takes the first removal's receipt. A lost reply still supersedes it.
      if (!refused && id > group.settled) {
        group.settled = id
        preservedBranchRuntimeTargetByScope.delete(scope)
        for (const earlier of group.pending) {
          if (earlier > id) {
            break
          }
          group.pending.delete(earlier)
        }
      }
    },
    dispose: () => {
      if (--group.active === 0) {
        removals.delete(scope)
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
        reason: preservedBranch.reason,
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
