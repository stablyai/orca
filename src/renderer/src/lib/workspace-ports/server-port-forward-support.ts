import { NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/workspace-ports-runtime-capabilities'
import { readCachedRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { resolveOwnerOrLocal } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { namedHostForOwnerRef } from '@/lib/workspace/ownership/resolve-owner'
import { getFixedWorkspaceOperationRoute } from '@/lib/workspace/ownership/fixed-workspace-operation-route'
import { findFolderWorkspaceOwner } from '@/lib/workspace/ownership/folder-workspace-runtime-owner'
import {
  findIndexedDetectedWorktrees,
  findIndexedWorktrees
} from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  parseExecutionHostId,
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

function rowMatchesEnvironment(
  row: { hostId?: string; runtimeOwnerEnvironmentId?: string },
  environmentId: string
): boolean {
  const parsed = parseExecutionHostId(row.hostId)
  const ownerEnvId = row.runtimeOwnerEnvironmentId?.trim()
  if (ownerEnvId) {
    return (
      ownerEnvId === environmentId &&
      (parsed?.kind !== 'runtime' || parsed.environmentId === environmentId)
    )
  }
  return parsed?.kind === 'runtime' && parsed.environmentId === environmentId
}

function scanRowsForEnvironment(
  rows: readonly { hostId?: string; runtimeOwnerEnvironmentId?: string }[],
  environmentId: string
): 'direct' | 'nested-ssh' | 'none' {
  let found = false
  for (const row of rows) {
    if (!rowMatchesEnvironment(row, environmentId)) {
      continue
    }
    if (parseExecutionHostId(row.hostId)?.kind === 'ssh') {
      return 'nested-ssh'
    }
    found = true
  }
  return found ? 'direct' : 'none'
}

/** True when `environmentId` publishes `worktreeId` directly without a nested SSH row on that server. */
function serverPublishesWorkspace(
  state: ServerPortForwardState,
  worktreeId: string,
  environmentId: string,
  serverHostId: ExecutionHostId
): boolean {
  if (getFixedWorkspaceOperationRoute(worktreeId, state)) {
    return false
  }
  const scope = parseWorkspaceKey(worktreeId)
  if (scope?.type === 'folder') {
    return findFolderWorkspaceOwner(state, scope.folderWorkspaceId, serverHostId) !== null
  }
  const listed = scanRowsForEnvironment(
    findIndexedWorktrees(selectWorktreesByRepo(state), worktreeId),
    environmentId
  )
  if (listed === 'nested-ssh') {
    return false
  }
  const detected = scanRowsForEnvironment(
    findIndexedDetectedWorktrees(selectDetectedWorktreesByRepo(state), worktreeId),
    environmentId
  )
  if (detected === 'nested-ssh') {
    return false
  }
  return listed === 'direct' || detected === 'direct'
}

/** Settle a host-less twin on the asking server if it publishes it, keeping an active SSH selection intact. */
function resolveServerOwnerHostId(
  state: ServerPortForwardState,
  environmentId: string,
  worktreeId: string,
  hostId: ExecutionHostId | undefined
): ExecutionHostId | undefined {
  if (hostId) {
    return hostId
  }
  const activeHost = parseExecutionHostId(namedHostForOwnerRef(state, { workspaceId: worktreeId }))
  if (
    activeHost?.kind === 'ssh' ||
    (activeHost?.kind === 'runtime' && activeHost.environmentId === environmentId)
  ) {
    return undefined
  }
  const serverHostId = toRuntimeExecutionHostId(environmentId)
  return serverPublishesWorkspace(state, worktreeId, environmentId, serverHostId)
    ? serverHostId
    : undefined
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
  const owner = resolveOwnerOrLocal(state, {
    workspaceId: worktreeId,
    hostId: resolveServerOwnerHostId(state, environmentId, worktreeId, hostId)
  })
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
