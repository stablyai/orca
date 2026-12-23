import {
  captureRuntimeEnvironmentMachine,
  getRuntimeEnvironmentRegistration,
  getRuntimeEnvironmentRevision,
  resolveContinuedRuntimeEnvironmentRevision
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { runtimeEnvironmentPairingChangedError } from '@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh'
import { runtimeEnvironmentPairingId } from '@/runtime/hosts/teammate-views/teammate-view-environment'
import { captureRuntimeTargetPairing } from '@/runtime/rpc/environment-revisions/runtime-target-pairing'
import { runtimeEnvironmentCapabilityProof } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { WORKTREE_REMOVE_HOST_QUALIFIED_RUNTIME_CAPABILITY } from '../../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { WorktreeSliceGet, WorktreeSliceSet } from '../listing/worktree-slice-types'
import type { RemoveWorktreeResult } from '../../../../../../shared/worktree/create-types'
import type { WorktreeSlice } from '../worktree-slice-contract'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { WorktreeOperationRoute } from '@/lib/workspace/ownership/worktree-operation-route'
import { getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'
import { appliedWorktreeCatalogVersionPatch } from '../listing/worktree-catalog-version-state'
import { translate } from '@/i18n/i18n'
import {
  captureWorkspaceVmOwners,
  cleanupEphemeralVmRuntimesForDeleted,
  type PairedWorkspaceVmCleanup
} from '@/runtime/ephemeral-vm/ephemeral-vm-runtime-cleanup'
import { purgeOrphanedRuntimeSshProjects } from './orphaned-runtime-ssh-project-purge'
import { completePreservedBranchCleanup } from './complete-preserved-branch-cleanup'
import { preservedBranchCleanupKey } from '../../../../../../shared/git/branches/preserved-branch-cleanup'
import {
  preservedBranchRuntimeTargetByCleanupKey,
  type PreservedBranchRequest,
  type PreservedBranchTarget
} from './preserved-branch-cleanup-target'
import { worktreeHostMatchOptions, worktreeMatchesHost } from '../listing/worktree-host-ownership'
import { PairedServerUpdateRequiredRemovalError } from '../../../../../../shared/worktree/removal/removal'

type PreservedBranchWorktree = Pick<Worktree, 'displayName' | 'isMainWorktree'> | undefined
type RemoveWorktreeSliceResult = Awaited<ReturnType<WorktreeSlice['removeWorktree']>>

export function remoteHostCollisionError(): Error {
  return new Error(
    translate(
      'auto.store.slices.workspace.cleanup.hostCollision',
      'Error: this workspace exists on multiple hosts at the same path'
    )
  )
}

export function pairedServerUpdateRequiredForHostCollisionError(serverName?: string): Error {
  const trimmedName = serverName?.trim()
  return new PairedServerUpdateRequiredRemovalError(
    trimmedName
      ? translate(
          'auto.store.slices.workspace.cleanup.hostCollisionUpdateNamedServer',
          'This workspace exists on multiple hosts at the same path. Update Orca on {{server}} to remove it safely.',
          { server: trimmedName }
        )
      : translate(
          'auto.store.slices.workspace.cleanup.hostCollisionUpdateServer',
          'This workspace exists on multiple hosts at the same path. Update Orca on the paired server to remove it safely.'
        )
  )
}

export async function capturePairedRemoval(
  target: Extract<RuntimeClientTarget, { kind: 'environment' }>,
  hostId: ExecutionHostId | null,
  worktreeId: string,
  get?: WorktreeSliceGet
) {
  const id = runtimeEnvironmentPairingId(target.environmentId)
  if (!hostId || !id) {
    throw remoteHostCollisionError()
  }
  const registration = getRuntimeEnvironmentRegistration(id)
  const machine = captureRuntimeEnvironmentMachine(id)
  const proof = await runtimeEnvironmentCapabilityProof(
    target.environmentId,
    WORKTREE_REMOVE_HOST_QUALIFIED_RUNTIME_CAPABILITY,
    undefined,
    { wake: true }
  )
  const { pairingRevision } = proof
  if (
    pairingRevision === undefined ||
    typeof proof.runtimeId !== 'string' ||
    !proof.runtimeId.trim()
  ) {
    throw remoteHostCollisionError()
  }
  if (!proof.supported) {
    const serverName = get?.().runtimeEnvironments.find(
      (entry) => entry.id === target.environmentId
    )?.name
    throw pairedServerUpdateRequiredForHostCollisionError(serverName)
  }
  const revision = () =>
    resolveContinuedRuntimeEnvironmentRevision(id, pairingRevision) ?? pairingRevision
  const samePairing = () =>
    machine.isCurrent() &&
    getRuntimeEnvironmentRevision(id) === revision() &&
    (revision() !== pairingRevision || getRuntimeEnvironmentRegistration(id) === registration)
  const assertBranchOwner = () => {
    if (registration ? !machine.isProven() : !samePairing()) {
      throw runtimeEnvironmentPairingChangedError()
    }
  }
  const owners = await captureWorkspaceVmOwners(worktreeId)
  return {
    proof: { runtimeId: proof.runtimeId, revision, samePairing },
    samePairing,
    canPruneScan: () => getRuntimeEnvironmentRevision(id) === undefined || samePairing(),
    vmCleanup: {
      owners,
      workspaceId: worktreeId,
      pairingRevision: () => (samePairing() ? revision() : null)
    },
    // Confirming a branch later starts a separate RPC under the same machine’s current credentials.
    branchTarget: (): PreservedBranchRequest => {
      assertBranchOwner()
      return {
        target: captureRuntimeTargetPairing(target, undefined, assertBranchOwner).target,
        // A relay pairing can survive replacement of the WSL runtime behind it.
        expectedEnvironmentRuntimeId: id === target.environmentId ? undefined : proof.runtimeId
      }
    }
  }
}

/** The row on the confirmed host only — a same-id row elsewhere must not stand in for it. */
export function findWorktreeOnConfirmedHost(
  get: WorktreeSliceGet,
  worktreeId: string,
  requiredExecutionHostId: ExecutionHostId | null
): PreservedBranchWorktree {
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  return get()
    .allWorktrees()
    .find(
      (entry) =>
        entry.id === worktreeId &&
        (!requiredExecutionHostId ||
          worktreeMatchesHost(
            entry,
            requiredExecutionHostId,
            worktreeHostMatchOptions(get(), repoId, requiredExecutionHostId)
          ))
    )
}

/** Prune only confirmed host row when a twin survives, retaining its branch follow-up. Still destroy the deleted workspace’s unshared VM or billing continues; no terminal teardown here races relay disposal. */
export async function completeSameIdHostScopedRemoval(args: {
  set: WorktreeSliceSet
  get: WorktreeSliceGet
  worktreeId: string
  requiredExecutionHostId: ExecutionHostId
  removalResult: RemoveWorktreeResult | undefined
  removalRoute: WorktreeOperationRoute | null
  target: PreservedBranchTarget
  worktreeBeforeRemoval: PreservedBranchWorktree
  suppressPreservedBranchToast: boolean
  paired?: PairedWorkspaceVmCleanup
  samePairing: () => boolean
}): Promise<Awaited<RemoveWorktreeSliceResult>> {
  const {
    set,
    get,
    worktreeId,
    requiredExecutionHostId,
    removalResult,
    removalRoute,
    target,
    worktreeBeforeRemoval,
    suppressPreservedBranchToast
  } = args
  // Why first: a listing scanned before this removal must not restore the dropped host row.
  const catalogVersion = removalResult?.catalogVersion
  if (catalogVersion && args.samePairing()) {
    set((s) =>
      appliedWorktreeCatalogVersionPatch(
        s,
        getRepoIdFromWorktreeId(worktreeId),
        requiredExecutionHostId,
        catalogVersion
      )
    )
  }
  const runtimeCleanup = await cleanupEphemeralVmRuntimesForDeleted({
    paired: args.paired,
    hostScopedWorkspaces: [{ workspaceId: worktreeId, executionHostId: requiredExecutionHostId }]
  })
  await purgeOrphanedRuntimeSshProjects(get, runtimeCleanup.destroyedSshTargetIds)
  // No force-delete action can safely target a different pairing.
  const preservedBranch =
    args.samePairing() || !removalResult?.preservedBranch
      ? removalResult?.preservedBranch
      : { ...removalResult.preservedBranch, head: undefined }
  if (!preservedBranch) {
    return { ok: true as const }
  }
  const runtimeEnvironment = removalRoute?.runtimeEnvironmentId
    ? { runtimeEnvironmentId: removalRoute.runtimeEnvironmentId }
    : {}
  const cleanup = {
    worktreeId,
    branchName: preservedBranch.branchName,
    expectedHead: preservedBranch.head,
    hostId: requiredExecutionHostId,
    ...runtimeEnvironment
  }
  if (preservedBranch.head) {
    preservedBranchRuntimeTargetByCleanupKey.set(preservedBranchCleanupKey(cleanup), {
      cleanup,
      target
    })
  }
  const branchCleanupOptions = { hostId: requiredExecutionHostId, ...runtimeEnvironment }
  const autoDeletedBranch = await completePreservedBranchCleanup({
    get,
    worktreeId,
    removalResult: { ...removalResult, preservedBranch },
    worktreeBeforeRemoval,
    branchCleanupOptions,
    suppressToast: suppressPreservedBranchToast
  })
  return {
    ok: true as const,
    ...(!autoDeletedBranch
      ? {
          preservedBranch: {
            ...preservedBranch,
            hostId: requiredExecutionHostId,
            ...runtimeEnvironment
          }
        }
      : {})
  }
}
