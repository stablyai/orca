import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { vmWorkspacesLeft } from '#shared/remote-runtime/ephemeral-vm-store/vm-workspaces-left'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { Worktree } from '#shared/worktree/types'

export type CloudVmDeleteTarget = Pick<Worktree, 'id' | 'hostId'>
/** Undefined while the VM hasn't answered, or couldn't. */
export type VmWorkspaceListing = RpcResultByMethod['worktree.list'] | undefined

// A skipped question waits this long for the VM, then is asked after all.
const SKIP_CHECK_LIMIT_MS = 2_000

/** Hosts of the VMs these deletions can destroy: Orca destroys a VM only through the workspace that owns it. */
export function cloudVmsAtRisk(
  runtimes: AppState['ephemeralVmRuntimesByWorkspaceId'],
  targets: readonly CloudVmDeleteTarget[]
): ExecutionHostId[] {
  const hosts = targets.flatMap(({ id, hostId }) => {
    const vm = runtimes[id]
    // Without an Orca server of its own, a VM can never prove itself empty, so Orca keeps it.
    if (!vm?.destroys || !hostId || parseExecutionHostId(hostId)?.kind !== 'runtime') {
      return []
    }
    const ownHostId = vm.runtimeEnvironmentId
      ? toRuntimeExecutionHostId(vm.runtimeEnvironmentId)
      : hostId
    return ownHostId === hostId ? [hostId] : []
  })
  return [...new Set(hosts)]
}

export async function listVmWorkspaces(
  hostId: ExecutionHostId,
  timeoutMs?: number
): Promise<VmWorkspaceListing> {
  const host = parseExecutionHostId(hostId)
  if (host?.kind !== 'runtime') {
    return undefined
  }
  try {
    return await callRuntimeRpc(
      { kind: 'environment', environmentId: host.environmentId },
      'worktree.list',
      {},
      { timeoutMs }
    )
  } catch {
    return undefined
  }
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
  ask: () => void
): void {
  const hosts = cloudVmsAtRisk(useAppStore.getState().ephemeralVmRuntimesByWorkspaceId, targets)
  if (hosts.length === 0) {
    remove()
    return
  }
  void Promise.all(
    hosts.map(async (hostId) =>
      isCloudVmLost(hostId, await listVmWorkspaces(hostId, SKIP_CHECK_LIMIT_MS), targets)
    )
  ).then((lost) => (lost.includes(true) ? ask() : remove()))
}
