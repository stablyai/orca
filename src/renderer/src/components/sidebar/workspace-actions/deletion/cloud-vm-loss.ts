import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { vmWorkspacesLeft } from '#shared/remote-runtime/ephemeral-vm-store/vm-workspaces-left'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { WorkspaceCleanupCandidate } from '#shared/workspace-cleanup/workspace-cleanup'
import { getWorkspaceCleanupCandidateHostId } from '#shared/workspace-cleanup/workspace-cleanup-host-identity'
import type { Worktree } from '#shared/worktree/types'

export type CloudVmDeleteTarget = Pick<Worktree, 'id' | 'hostId'>
/** Undefined when the VM couldn't answer in time. */
export type VmWorkspaceListing = RpcResultByMethod['worktree.list'] | undefined

// Delete, or a skipped question, waits this long for the VM; then the question warns.
const ANSWER_LIMIT_MS = 2_000

export function toCloudVmDeleteTarget(candidate: WorkspaceCleanupCandidate): CloudVmDeleteTarget {
  return { id: candidate.worktreeId, hostId: getWorkspaceCleanupCandidateHostId(candidate) }
}

/** Hosts of the VMs these deletions can destroy: Orca destroys a VM only through the workspace that owns it. */
export function cloudVmsAtRisk(
  vms: AppState['destroyableVms'],
  targets: readonly CloudVmDeleteTarget[]
): ExecutionHostId[] {
  const hosts = targets.flatMap(({ id, hostId }) => {
    // Without an Orca server of its own, a VM can never prove itself empty, so Orca keeps it.
    if (!hostId || parseExecutionHostId(hostId)?.kind !== 'runtime') {
      return []
    }
    const ownsVm = vms.some(
      (vm) =>
        vm.workspaceId === id &&
        (!vm.runtimeEnvironmentId || toRuntimeExecutionHostId(vm.runtimeEnvironmentId) === hostId)
    )
    return ownsVm ? [hostId] : []
  })
  return [...new Set(hosts)]
}

export async function listVmWorkspaces(hostId: ExecutionHostId): Promise<VmWorkspaceListing> {
  const host = parseExecutionHostId(hostId)
  if (host?.kind !== 'runtime') {
    return undefined
  }
  return withTimeout<VmWorkspaceListing>(
    callRuntimeRpc(
      { kind: 'environment', environmentId: host.environmentId },
      'worktree.list',
      {},
      { timeoutMs: ANSWER_LIMIT_MS }
    ),
    ANSWER_LIMIT_MS,
    undefined
  )
}

/** True unless the VM names a workspace these deletions leave on it. */
export function isCloudVmLost(
  hostId: ExecutionHostId,
  listing: VmWorkspaceListing,
  targets: readonly CloudVmDeleteTarget[]
): boolean {
  const deleted = new Set(
    targets.filter((target) => target.hostId === hostId).map((target) => target.id)
  )
  return !listing || !vmWorkspacesLeft(listing, deleted)?.length
}

/** For a removal that skips its dialog: asks after all when it takes a cloud VM with it. */
export function runUnlessCloudVmLost(
  targets: readonly CloudVmDeleteTarget[],
  remove: () => void,
  ask: (lostVmHosts: ReadonlySet<ExecutionHostId>) => void
): void {
  const hosts = cloudVmsAtRisk(useAppStore.getState().destroyableVms, targets)
  if (hosts.length === 0) {
    remove()
    return
  }
  void Promise.all(
    hosts.map(async (hostId) =>
      isCloudVmLost(hostId, await listVmWorkspaces(hostId), targets) ? [hostId] : []
    )
  ).then((lost) => (lost.flat().length > 0 ? ask(new Set(lost.flat())) : remove()))
}
