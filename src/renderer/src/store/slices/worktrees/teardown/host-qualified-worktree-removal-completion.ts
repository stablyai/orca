/** Post-dispatch steps of a confirmed-host removal; loads with the deferred removal body, not at boot. */
import type { WorktreeSliceGet, WorktreeSliceSet } from '../listing/worktree-slice-types'
import type { RemoveWorktreeResult } from '../../../../../../shared/worktree/create-types'
import type { WorktreeSlice } from '../worktree-slice-contract'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  getWorktreeOperationOwnerHostIds,
  type WorktreeOperationRoute
} from '@/lib/workspace/ownership/worktree-operation-route'
import { getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'
import { appliedWorktreeCatalogVersionPatch } from '../listing/worktree-catalog-version-state'
import { translate } from '@/i18n/i18n'
import { cleanupEphemeralVmRuntimesForDeleted } from '@/runtime/ephemeral-vm/ephemeral-vm-runtime-cleanup'
import { purgeOrphanedRuntimeSshProjects } from './orphaned-runtime-ssh-project-purge'
import { completePreservedBranchCleanup } from './complete-preserved-branch-cleanup'
import { preservedBranchCleanupKey } from '../../../../../../shared/git/branches/preserved-branch-cleanup'
import { preservedBranchRuntimeTargetByCleanupKey } from './preserved-branch-cleanup-target'
import { worktreeHostMatchOptions, worktreeMatchesHost } from '../listing/worktree-host-ownership'
import { WORKTREE_REMOVE_HOST_QUALIFIED_RUNTIME_CAPABILITY } from '../../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import {
  runtimeEnvironmentCapabilityProof,
  type RuntimeCapabilityProof
} from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { dropConfirmedHostRow } from './host-qualified-worktree-row-removal'

type PreservedBranchWorktree = Pick<Worktree, 'displayName' | 'isMainWorktree'> | undefined
type RemoveWorktreeSliceResult = Awaited<ReturnType<WorktreeSlice['removeWorktree']>>

function hostCollisionMessage(): string {
  return translate(
    'auto.store.slices.workspace.cleanup.hostCollision',
    'Error: this workspace exists on multiple hosts at the same path'
  )
}

/** Allow colliding paired-remote deletes only when the host proves it honors hostId on worktree.rm; older or unreachable hosts fail closed. */
export async function resolveHostQualifiedRemoteRemovalProof(
  get: WorktreeSliceGet,
  worktreeId: string,
  target: RuntimeClientTarget,
  hostId: ExecutionHostId | undefined
): Promise<{ ok: true; proof?: RuntimeCapabilityProof } | { ok: false; error: string }> {
  if (target.kind === 'local') {
    return { ok: true }
  }
  if (getWorktreeOperationOwnerHostIds(get(), worktreeId).length <= 1) {
    return { ok: true }
  }
  if (!hostId) {
    return { ok: false, error: hostCollisionMessage() }
  }
  try {
    const proof = await runtimeEnvironmentCapabilityProof(
      target.environmentId,
      WORKTREE_REMOVE_HOST_QUALIFIED_RUNTIME_CAPABILITY
    )
    return proof.supported ? { ok: true, proof } : { ok: false, error: hostCollisionMessage() }
  } catch {
    return { ok: false, error: hostCollisionMessage() }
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
  target: RuntimeClientTarget
  worktreeBeforeRemoval: PreservedBranchWorktree
  suppressPreservedBranchToast: boolean
  rowAlreadyDropped?: boolean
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
  if (catalogVersion) {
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
    hostScopedWorkspaces: [{ workspaceId: worktreeId, executionHostId: requiredExecutionHostId }]
  })
  await purgeOrphanedRuntimeSshProjects(get, runtimeCleanup.destroyedSshTargetIds)
  if (!args.rowAlreadyDropped) {
    dropConfirmedHostRow(set, worktreeId, requiredExecutionHostId)
  }
  const preservedBranch = removalResult?.preservedBranch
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
  preservedBranchRuntimeTargetByCleanupKey.set(preservedBranchCleanupKey(cleanup), {
    cleanup,
    target
  })
  const branchCleanupOptions = { hostId: requiredExecutionHostId, ...runtimeEnvironment }
  const autoDeletedBranch = await completePreservedBranchCleanup({
    get,
    worktreeId,
    removalResult,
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
