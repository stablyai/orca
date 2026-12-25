import { getManagedOrcadFenceEnvironmentId } from '../../../shared/remote-runtime/ssh/managed-orcad-ssh-owner'
import {
  getRuntimeSshAccess,
  type KnownRuntimeEnvironment,
  type RuntimeSshTunnelLink
} from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { PortForwardEntry, SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { SshConnection } from '../../ssh/connection/ssh-connection'
import { adoptSshConnection } from '../../ssh/connection/ssh-connection-attribution'
import type { SshConnectionManager } from '../../ssh/connection/ssh-connection-manager'
import type { getSshTargetRegistryStore } from '../../ssh/targets/ssh-target-registry'
import type { SshPortForwardManager } from '../../ssh/port-forwarding/ssh-port-forward'

export type ActiveOrcadTunnel = {
  pairingRevision?: number
  connection: SshConnection
  forwardId: string
  localPort: number
  /** Bound port may differ from the persisted preferred port. */
  remotePort: number
  preferredPort: number
  sshTargetGeneration: number
  targetId: string
  transportGeneration: number
}

type ManagedTunnelExpectation = {
  environmentId: string
  sshTargetId: string
  sshTargetGeneration: number
  localPort: number
  remotePort: number
}

export function managedTunnelAccess(
  environment: KnownRuntimeEnvironment | null | undefined,
  target: SshTarget | null | undefined,
  expected: ManagedTunnelExpectation
): RuntimeSshTunnelLink | null {
  const access = environment ? getRuntimeSshAccess(environment) : undefined
  return environment?.id === expected.environmentId &&
    environment.connectionDependency === 'ssh-tunnel' &&
    access?.sshTargetId === expected.sshTargetId &&
    access.sshTargetGeneration === expected.sshTargetGeneration &&
    access.localPort === expected.localPort &&
    access.remotePort === expected.remotePort &&
    target?.generation === expected.sshTargetGeneration &&
    getManagedOrcadFenceEnvironmentId(target) === expected.environmentId
    ? access
    : null
}

export function managedTunnelStillPaired(
  built: KnownRuntimeEnvironment,
  current: KnownRuntimeEnvironment | null,
  target: SshTarget | null | undefined,
  expected: ManagedTunnelExpectation
): boolean {
  return (
    current?.runtimeId === built.runtimeId &&
    (current.pairingRevision ?? current.createdAt) === (built.pairingRevision ?? built.createdAt) &&
    managedTunnelAccess(current, target, expected) !== null
  )
}

export function resolveManagedTunnelBinding(
  environment: KnownRuntimeEnvironment,
  dependencies: {
    getConnectionManager: () => SshConnectionManager | null
    getTargetStore: () => ReturnType<typeof getSshTargetRegistryStore>
  }
): {
  deployment: RuntimeSshTunnelLink
  targetStore: NonNullable<ReturnType<typeof getSshTargetRegistryStore>>
  connectionManager: SshConnectionManager
  target: SshTarget
} {
  const deployment = getRuntimeSshAccess(environment)
  if (!deployment || environment.connectionDependency !== 'ssh-tunnel') {
    throw new Error('Managed orcad environment is missing its SSH tunnel dependency.')
  }
  const targetStore = dependencies.getTargetStore()
  const connectionManager = dependencies.getConnectionManager()
  if (!targetStore || !connectionManager) {
    throw new Error('SSH is unavailable on this client; this host’s Orca server is unverifiable.')
  }
  const target = targetStore.getTarget(deployment.sshTargetId)
  if (!target || target.generation !== deployment.sshTargetGeneration) {
    throw new Error('The SSH registration for this host’s Orca server was removed or re-created.')
  }
  if (getManagedOrcadFenceEnvironmentId(target) !== environment.id) {
    throw new Error('The SSH target is no longer owned by this host’s Orca server.')
  }
  return { deployment, targetStore, connectionManager, target }
}

/** Delete the record only if a successor has not replaced this tunnel. */
export async function dropActiveOrcadTunnel(
  active: Map<string, ActiveOrcadTunnel>,
  forwards: SshPortForwardManager,
  environmentId: string,
  entry: ActiveOrcadTunnel | undefined
): Promise<void> {
  if (!entry) {
    return
  }
  await forwards.removeForwardAndWait(entry.forwardId)
  if (active.get(environmentId) === entry) {
    active.delete(environmentId)
  }
}

export function forgetClosedOrcadForward(
  tunnels: Map<string, ActiveOrcadTunnel>,
  forwardId: string
): void {
  for (const [id, tunnel] of tunnels) {
    if (tunnel.forwardId === forwardId) {
      tunnels.delete(id)
    }
  }
}

export function orcadEnvironmentsOnTarget(
  targetId: string,
  buildTargets: ReadonlyMap<string, string>,
  active: ReadonlyMap<string, ActiveOrcadTunnel>
): string[] {
  const ids = new Set([...buildTargets.keys(), ...active.keys()])
  return [...ids].filter(
    (id) => buildTargets.get(id) === targetId || active.get(id)?.targetId === targetId
  )
}

export function activeTunnelMatches(
  active: ActiveOrcadTunnel | undefined,
  current: {
    connection: SshConnection
    transportGeneration: number
    target: SshTarget
    deployment: RuntimeSshTunnelLink
  }
): boolean {
  return (
    active?.connection === current.connection &&
    active.transportGeneration === current.transportGeneration &&
    active.targetId === current.target.id &&
    active.sshTargetGeneration === current.target.generation &&
    active.localPort === current.deployment.localPort &&
    active.preferredPort === current.deployment.remotePort
  )
}

export function recordActiveOrcadTunnel(
  active: Map<string, ActiveOrcadTunnel>,
  environmentId: string,
  forward: PortForwardEntry,
  tunnel: Omit<ActiveOrcadTunnel, 'forwardId' | 'localPort' | 'remotePort'>
): void {
  // Adopt the transport so cancellation of its original connect cannot close this tunnel.
  adoptSshConnection(tunnel.connection)
  active.set(environmentId, {
    ...tunnel,
    forwardId: forward.id,
    localPort: forward.localPort,
    remotePort: forward.remotePort
  })
}

/** Superseded builds must not report success. */
class OrcadTunnelSupersededError extends Error {
  constructor() {
    super('Orca SSH tunnel setup was superseded.')
    this.name = 'OrcadTunnelSupersededError'
  }
}

export function supersededTunnelError(): Error {
  return new OrcadTunnelSupersededError()
}

export function managedTunnelRelease(
  active: Map<string, ActiveOrcadTunnel>,
  generations: Map<string, number>,
  managerGeneration: () => number,
  remove: (forwardId: string) => Promise<unknown>
) {
  const replacements = new Map<string, symbol>()
  function replace(id: string): Promise<void> {
    replacements.set(id, Symbol())
    return close(id)
  }
  async function close(id: string): Promise<void> {
    generations.set(id, (generations.get(id) ?? 0) + 1)
    const tunnel = active.get(id)
    if (tunnel) {
      active.delete(id)
      await remove(tunnel.forwardId)
    }
  }

  // Removing a stored pairing may race a rebuild or a new tunnel under the same ID.
  function captureClose(id: string, revision: number): () => Promise<boolean> {
    const manager = managerGeneration()
    const owner = replacements.get(id)
    const current = () => managerGeneration() === manager && replacements.get(id) === owner
    const tunnel = active.get(id)
    return async () => {
      const live = active.get(id)
      if (!current() || (live && live !== tunnel && live.pairingRevision !== revision)) {
        return false
      }
      await close(id).catch(() => undefined)
      return current() && !active.has(id)
    }
  }
  return { close, replace, captureClose, dispose: () => replacements.clear() }
}
