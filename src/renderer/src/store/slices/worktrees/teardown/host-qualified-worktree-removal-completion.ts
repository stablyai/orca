import {
  captureRuntimeEnvironmentMachine,
  getRuntimeEnvironmentRegistration,
  getRuntimeEnvironmentRevision,
  resolveContinuedRuntimeEnvironmentRevision
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { runtimeEnvironmentPairingId } from '@/runtime/hosts/teammate-views/teammate-view-environment'
import { runtimeEnvironmentCapabilityProof } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { WORKTREE_REMOVE_HOST_QUALIFIED_RUNTIME_CAPABILITY } from '../../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { WorktreeSliceGet, WorktreeSliceSet } from '../listing/worktree-slice-types'
import type { RemoveWorktreeResult } from '../../../../../../shared/worktree/create-types'
import type { RendererRemoveWorktreeResult } from './renderer-remove-worktree-result'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { isEphemeralVmRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  isRuntimeOwnedSshTargetId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { getManagedOrcadSshTargetId } from '../../../../../../shared/execution-host/managed-orcad-execution-host'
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
import {
  forgetPreservedBranchCleanup,
  rememberPreservedBranchCleanup,
  type PreservedBranchTarget
} from './preserved-branch-cleanup-target'
import { selectWorktreesByRepo } from '../../../workspaces/catalog/workspace-record-fields'
import { getIndexedWorktreesById } from '../listing/worktree-catalog-index'
import { worktreeHostMatchOptions, worktreeMatchesHost } from '../listing/worktree-host-ownership'
import { PairedServerUpdateRequiredRemovalError } from '../../../../../../shared/worktree/removal/removal'

type PreservedBranchWorktree = Pick<Worktree, 'displayName' | 'isMainWorktree'> | undefined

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

async function proveRemovalHost(
  target: Extract<RuntimeClientTarget, { kind: 'environment' }>,
  pairingRevision: number,
  get: WorktreeSliceGet
): Promise<string> {
  const proof = await runtimeEnvironmentCapabilityProof(
    target.environmentId,
    WORKTREE_REMOVE_HOST_QUALIFIED_RUNTIME_CAPABILITY,
    undefined,
    { wake: true }
  )
  if (
    proof.pairingRevision !== pairingRevision ||
    typeof proof.runtimeId !== 'string' ||
    !proof.runtimeId.trim()
  ) {
    throw remoteHostCollisionError()
  }
  if (!proof.supported) {
    const serverName = get().runtimeEnvironments.find(
      (entry) => entry.id === target.environmentId
    )?.name
    throw pairedServerUpdateRequiredForHostCollisionError(serverName)
  }
  return proof.runtimeId
}

export async function capturePairedRemoval(
  get: WorktreeSliceGet,
  target: Extract<RuntimeClientTarget, { kind: 'environment' }>,
  hostId: ExecutionHostId | null,
  worktreeId: string,
  hasTwin: boolean
) {
  const id = runtimeEnvironmentPairingId(target.environmentId)
  const pairingRevision = id && getRuntimeEnvironmentRevision(id)
  if (!id || typeof pairingRevision !== 'number' || (hasTwin && !hostId)) {
    if (hasTwin) {
      throw remoteHostCollisionError()
    }
    return undefined
  }
  const registration = getRuntimeEnvironmentRegistration(id)
  const machine = captureRuntimeEnvironmentMachine(id)
  const runtimeId = hasTwin ? await proveRemovalHost(target, pairingRevision, get) : undefined
  const revision = () =>
    resolveContinuedRuntimeEnvironmentRevision(id, pairingRevision) ?? pairingRevision
  const samePairing = () =>
    machine.isCurrent() &&
    getRuntimeEnvironmentRevision(id) === revision() &&
    (revision() !== pairingRevision || getRuntimeEnvironmentRegistration(id) === registration)
  // The renderer can lag the VM store. Only a known user-managed host can proceed without it.
  const owners = await captureWorkspaceVmOwners(worktreeId).catch((error) => {
    const state = get()
    const host = state.runtimeEnvironments.find((row) => row.id === id)
    if (
      host &&
      !isEphemeralVmRuntimeEnvironment(host) &&
      !isRuntimeOwnedSshTargetId(getManagedOrcadSshTargetId(host)) &&
      !state.ephemeralVmRuntimesByWorkspaceId[worktreeId]
    ) {
      return []
    }
    throw error
  })
  return {
    revision,
    proof: runtimeId ? { runtimeId, revision, samePairing } : undefined,
    samePairing,
    canPruneScan: () => getRuntimeEnvironmentRevision(id) === undefined || samePairing(),
    vmCleanup: {
      owners,
      workspaceId: worktreeId,
      pairingRevision: () => (samePairing() ? revision() : null)
    }
  }
}

/** The row on the confirmed host only — a same-id row elsewhere must not stand in for it. */
export function captureRemovalCheckout(
  get: WorktreeSliceGet,
  worktreeId: string,
  requiredExecutionHostId: ExecutionHostId | null
) {
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  const currentRow = () => {
    const state = get()
    const rows = getIndexedWorktreesById(selectWorktreesByRepo(state), worktreeId)
    if (!requiredExecutionHostId) {
      return rows.length === 1 ? rows[0] : undefined
    }
    const options = worktreeHostMatchOptions(state, repoId, requiredExecutionHostId)
    return rows.find((entry) => worktreeMatchesHost(entry, requiredExecutionHostId, options))
  }
  const worktreeBeforeRemoval = currentRow()
  const instanceId =
    worktreeBeforeRemoval?.instanceId ?? worktreeBeforeRemoval?.identity?.instanceId
  // A new checkout can take this host and path during any teardown wait.
  let replaced = false
  const replacement = () => {
    const row = instanceId ? currentRow() : undefined
    const current = row?.instanceId ?? row?.identity?.instanceId
    return current && current !== instanceId ? row : undefined
  }
  const instanceChanged = () => {
    replaced ||= Boolean(replacement())
    return replaced
  }
  const allowsBranchDelete = (result: RemoveWorktreeResult) => {
    // The paired host verifies the saved head and every checkout before deleting a ref.
    const branch = replacement()?.branch
    const saved = result?.preservedBranch
    return Boolean(
      result?.preservedBranchRefOnly === true &&
      saved?.head &&
      branch?.startsWith('refs/heads/') &&
      branch !== `refs/heads/${saved.branchName}`
    )
  }
  return { worktreeBeforeRemoval, instanceChanged, allowsBranchDelete }
}

// The old VM still needs cleanup when a new pairing owns the same workspace ID.
export async function completeSameIdHostScopedRemoval(args: {
  set: WorktreeSliceSet
  get: WorktreeSliceGet
  worktreeId: string
  requiredExecutionHostId: ExecutionHostId
  removalResult: RemoveWorktreeResult | undefined
  paired?: PairedWorkspaceVmCleanup
  samePairing: () => boolean
}): Promise<void> {
  const { set, get, worktreeId, requiredExecutionHostId, removalResult } = args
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
}

// Report the previous checkout's branch, but never offer a deletion against a successor.
export async function completeRemovalBranch(args: {
  ownsBranchCleanup: () => boolean
  get: WorktreeSliceGet
  worktreeId: string
  hostId: ExecutionHostId | undefined
  removalResult: RemoveWorktreeResult
  removalRoute: WorktreeOperationRoute | null
  target: PreservedBranchTarget
  worktreeBeforeRemoval: PreservedBranchWorktree
  suppressPreservedBranchToast: boolean
  canDelete: () => boolean
}): Promise<RendererRemoveWorktreeResult['preservedBranch']> {
  const { get, worktreeId, hostId, removalRoute, target, worktreeBeforeRemoval, removalResult } =
    args
  const saved = removalResult?.preservedBranch
  if (!saved) {
    return undefined
  }
  const cleanup = rememberPreservedBranchCleanup(
    worktreeId,
    args.ownsBranchCleanup() ? saved : { ...saved, head: undefined },
    hostId,
    removalRoute,
    target
  )
  if (!cleanup) {
    return undefined
  }
  const preservedBranch =
    cleanup.expectedHead && args.canDelete() ? saved : { ...saved, head: undefined }
  const branchCleanupOptions = {
    hostId,
    runtimeEnvironmentId: cleanup.runtimeEnvironmentId,
    confirmation: cleanup
  }
  const autoDeleted = await completePreservedBranchCleanup({
    get,
    worktreeId,
    removalResult: { ...removalResult, preservedBranch },
    worktreeBeforeRemoval,
    branchCleanupOptions,
    suppressToast: args.suppressPreservedBranchToast,
    canDelete: args.canDelete
  })
  if (autoDeleted) {
    return undefined
  }
  if (!preservedBranch.head || !args.canDelete()) {
    forgetPreservedBranchCleanup(cleanup)
    return { ...preservedBranch, head: undefined, cleanup: { ...cleanup, expectedHead: undefined } }
  }
  return { ...preservedBranch, cleanup }
}
