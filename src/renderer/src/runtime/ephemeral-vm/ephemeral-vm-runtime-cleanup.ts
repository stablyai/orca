import type {
  EphemeralVmRuntimeRecord,
  EphemeralVmWorkspaceDeletion
} from '#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import type { Worktree } from '#shared/worktree/types'
import {
  isRuntimeOwnedSshTargetId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { refreshRuntimeEnvironmentCatalog } from '@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh'

/** Destroy runtimes for removed workspaces and runtime-owned SSH targets. Share with project removal because SSH-mode main worktrees delete through that path; classify targets so callers purge only confirmed destruction. */
type EphemeralVmCleanupSummary = {
  destroyedSshTargetIds: string[]
  retainedSshTargetIds: string[]
}

type VmOwner = Pick<
  EphemeralVmRuntimeRecord,
  'id' | 'workspaceId' | 'runtimeEnvironmentId' | 'sshTargetId' | 'cleanupStatus'
>

// A re-pair can publish a new VM under the same host and workspace IDs before deletion returns.
export async function captureWorkspaceVmOwners(workspaceId: string): Promise<VmOwner[]> {
  const records = (await window.api.ephemeralVm?.listRuntimes?.(workspaceId)) ?? []
  return records
    .filter((record) => record.workspaceId === workspaceId)
    .map(({ id, workspaceId, runtimeEnvironmentId, sshTargetId, cleanupStatus }) => ({
      id,
      workspaceId,
      runtimeEnvironmentId,
      sshTargetId,
      cleanupStatus
    }))
}

export type PairedWorkspaceVmCleanup = {
  owners: VmOwner[]
  pendingHost: () => string | null
  workspaceId: string
  pairingRevision: () => number | null
}

type DeletedWorkspace = {
  workspaceId: string
  desktopWorktrees: () => readonly Pick<Worktree, 'id' | 'hostId' | 'isMainWorktree'>[]
}

function vmExecutionHostIds(vm: VmOwner): ExecutionHostId[] {
  return [
    ...(vm.runtimeEnvironmentId ? [toRuntimeExecutionHostId(vm.runtimeEnvironmentId)] : []),
    ...(vm.sshTargetId ? [toSshExecutionHostId(vm.sshTargetId)] : [])
  ]
}

function vmWorkspaceDeletion(
  { workspaceId, desktopWorktrees }: DeletedWorkspace,
  vm: VmOwner
): EphemeralVmWorkspaceDeletion {
  const vmHostIds = vmExecutionHostIds(vm)
  const lastSeen = desktopWorktrees().find(
    ({ id, hostId, isMainWorktree }) =>
      !isMainWorktree && id !== workspaceId && vmHostIds.some((vmHostId) => vmHostId === hostId)
  )
  return { workspaceId, lastSeenWorkspaceId: lastSeen?.id }
}

const destroyedVmHostIds = new Set<ExecutionHostId>()

/** Whatever was only on this VM is gone with it, including branches Git kept. */
export function wasVmDestroyed(hostId: ExecutionHostId | undefined): boolean {
  return hostId !== undefined && destroyedVmHostIds.has(hostId)
}

export async function cleanupEphemeralVmRuntimesForDeleted(args: {
  /** Workspace deletes only: keeps a VM not proven empty. Project removal destroys it. */
  deletedWorkspace?: DeletedWorkspace
  paired?: PairedWorkspaceVmCleanup
  workspaceIds?: readonly string[]
  /** Workspace owners whose same-id siblings on other hosts must survive. */
  hostScopedWorkspaces?: readonly {
    workspaceId: string
    executionHostId: ExecutionHostId
  }[]
  // Also destroy runtimes pinned to these raw SSH target IDs even without a matching workspace.
  runtimeOwnedSshTargetIds?: readonly string[]
}): Promise<EphemeralVmCleanupSummary> {
  const destroyedSshTargetIds = new Set<string>()
  const retainedSshTargetIds = new Set<string>()
  try {
    const workspaceIdSet = new Set(args.workspaceIds ?? [])
    const sshTargetIdSet = new Set(
      (args.runtimeOwnedSshTargetIds ?? []).filter((id) => isRuntimeOwnedSshTargetId(id))
    )
    const hostScopedWorkspaceIdentities = new Set(
      (args.hostScopedWorkspaces ?? []).map((target) =>
        composeWorktreeHostIdentity(target.executionHostId, target.workspaceId)
      )
    )
    const runtimeMatchesWorkspace = (runtime: VmOwner): boolean => {
      const { workspaceId } = runtime
      return (
        workspaceId !== undefined &&
        (workspaceIdSet.has(workspaceId) ||
          vmExecutionHostIds(runtime).some((hostId) =>
            hostScopedWorkspaceIdentities.has(composeWorktreeHostIdentity(hostId, workspaceId))
          ))
      )
    }
    let runtimes = args.paired?.owners ?? (await window.api.ephemeralVm.listRuntimes())
    const pending = args.paired?.pendingHost()
    if (pending && args.paired) {
      const late = await captureWorkspaceVmOwners(args.paired.workspaceId).catch(() => [])
      if (args.paired.pendingHost() === pending) {
        runtimes = runtimes.concat(late.filter((row) => row.runtimeEnvironmentId === pending))
      }
    }
    const matchingRuntimes = runtimes.filter(
      (runtime) =>
        (runtime.cleanupStatus !== 'succeeded' || runtime.sshTargetId !== undefined) &&
        (runtimeMatchesWorkspace(runtime) ||
          (runtime.sshTargetId !== undefined && sshTargetIdSet.has(runtime.sshTargetId)))
    )
    let releasedServer = false
    for (const runtime of matchingRuntimes) {
      try {
        const cleaned = await window.api.ephemeralVm.cleanup({
          runtimeId: runtime.id,
          owner: args.paired
            ? {
                workspaceId: args.paired.workspaceId,
                pairingRevision: args.paired.pairingRevision()
              }
            : undefined,
          deletion: args.deletedWorkspace && vmWorkspaceDeletion(args.deletedWorkspace, runtime)
        })
        if (cleaned.cleanupStatus === 'succeeded') {
          for (const hostId of vmExecutionHostIds(runtime)) {
            destroyedVmHostIds.add(hostId)
          }
        }
        releasedServer ||=
          runtime.runtimeEnvironmentId !== undefined || runtime.sshTargetId !== undefined
        if (runtime.sshTargetId) {
          const targetIds = cleaned.sshTargetId ? retainedSshTargetIds : destroyedSshTargetIds
          targetIds.add(runtime.sshTargetId)
        }
      } catch (error) {
        console.error('Failed to clean up ephemeral VM runtime for deleted workspace:', error)
        if (runtime.sshTargetId) {
          retainedSshTargetIds.add(runtime.sshTargetId)
        }
      }
    }
    if (releasedServer) {
      // Cleanup can forget the VM's server; purge its rows now instead of on the next catalog read.
      await refreshRuntimeEnvironmentCatalog()
    }
  } catch (error) {
    console.error('Failed to clean up ephemeral VM runtime for deleted workspace:', error)
    for (const targetId of args.runtimeOwnedSshTargetIds ?? []) {
      if (isRuntimeOwnedSshTargetId(targetId)) {
        retainedSshTargetIds.add(targetId)
      }
    }
  }
  return {
    destroyedSshTargetIds: [...destroyedSshTargetIds],
    retainedSshTargetIds: [...retainedSshTargetIds]
  }
}
