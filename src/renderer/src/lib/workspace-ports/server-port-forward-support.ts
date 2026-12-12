import { NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/workspace-ports-runtime-capabilities'
import { readCachedRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { resolveOwnerOrLocal } from '@/lib/workspace/ownership/worktree-runtime-owner'
import {
  findIndexedDetectedWorktrees,
  findIndexedWorktreeOwnerForHost
} from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  getOrcadSshDeployment,
  isWslHostRuntimeEnvironment,
  type OrcadDeploymentLink
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'

type ServerPortForwardState = Omit<WorktreeRuntimeOwnerState, 'runtimeEnvironments'> & {
  runtimeEnvironments?: readonly { id: string; orcadDeployment?: OrcadDeploymentLink }[]
  /** This desktop's own SSH targets; a paired server's targets live on that server. */
  sshTargetLabels?: ReadonlyMap<string, string>
}

// The store registers itself so link routing need not import it.
let readOwnerState: (() => ServerPortForwardState) | null = null

export function registerServerPortForwardStateAccessor(fn: () => ServerPortForwardState): void {
  readOwnerState = fn
}

/** A server Orca deployed over SSH forwards through that SSH connection, as its Ports panel does. */
export function serverSshForwardTargetId(environmentId: string): string | null {
  const environment = readOwnerState?.()?.runtimeEnvironments?.find(
    (candidate) => candidate.id === environmentId
  )
  return (environment && getOrcadSshDeployment(environment)?.sshTargetId) || null
}

/** A WSL distro of this computer added as a host; its loopback can be Windows' own. */
export function serverIsWslHost(environmentId: string): boolean {
  const environment = readOwnerState?.()?.runtimeEnvironments?.find(
    (candidate) => candidate.id === environmentId
  )
  return environment ? isWslHostRuntimeEnvironment(environment) : false
}

/** Whether this desktop can forward an SSH host's localhost ports over its own connection to it. */
export function sshForwardsPorts(targetId: string): boolean {
  return (
    typeof window !== 'undefined' &&
    window.api?.ssh?.ensurePortForward !== undefined &&
    readOwnerState?.()?.sshTargetLabels?.has(targetId) === true
  )
}

/** Whether this desktop can forward the paired server's localhost ports: over SSH for a server
 *  deployed that way, else over its own connection, from its last probed status. */
export function serverForwardsPorts(environmentId: string): boolean {
  const sshTargetId = serverSshForwardTargetId(environmentId)
  if (sshTargetId !== null) {
    return sshForwardsPorts(sshTargetId)
  }
  return (
    typeof window !== 'undefined' &&
    window.api?.runtimeEnvironments?.portForwards !== undefined &&
    readCachedRuntimeEnvironmentCapability(
      environmentId,
      NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY
    ) === true
  )
}

/** With no host named, the server that would forward the port answers for a twin id, but only if it
 *  publishes that id itself. Uses the cached owner indexes because browser-pane render calls this. */
function serverPublishesWorktree(
  state: ServerPortForwardState,
  worktreeId: string,
  hostId: ExecutionHostId
): boolean {
  return (
    findIndexedWorktreeOwnerForHost(selectWorktreesByRepo(state), worktreeId, hostId) !== null ||
    findIndexedDetectedWorktrees(selectDetectedWorktreesByRepo(state), worktreeId, hostId).length >
      0
  )
}

/** The workspace runs on the paired server itself; one on an SSH host or WSL distro the server reaches has another localhost. */
export function workspaceRunsOnServer(
  environmentId: string,
  worktreeId: string | null | undefined,
  hostId?: ExecutionHostId
): boolean {
  const state = readOwnerState?.()
  if (!state || !worktreeId) {
    return false
  }
  // The owner keeps a nested SSH target as its place; `local` is the server's own machine.
  // Match resolveNativeChatHttpLinkSourceOwner so restored folder sessions on a paired server resolve here too.
  const serverHostId = toRuntimeExecutionHostId(environmentId)
  const ownerHostId =
    hostId ?? (serverPublishesWorktree(state, worktreeId, serverHostId) ? serverHostId : undefined)
  const owner = resolveOwnerOrLocal(state, { workspaceId: worktreeId, hostId: ownerHostId })
  return (
    owner.kind === 'resolved' &&
    owner.owner.endpoint.kind === 'environment' &&
    owner.owner.endpoint.environmentId === environmentId &&
    owner.owner.at === 'local'
  )
}

/** A system-browser open of this workspace's server localhost can go through a forward of that port. */
export function serverForwardsWorkspacePorts(
  environmentId: string,
  worktreeId: string | null | undefined,
  hostId?: ExecutionHostId
): boolean {
  return (
    serverForwardsPorts(environmentId) && workspaceRunsOnServer(environmentId, worktreeId, hostId)
  )
}
