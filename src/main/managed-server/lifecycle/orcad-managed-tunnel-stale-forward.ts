import {
  getRuntimeSshAccess,
  type KnownRuntimeEnvironment
} from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { SshPortForwardManager } from '../../ssh/port-forwarding/ssh-port-forward'
import type { getSshTargetRegistryStore } from '../../ssh/targets/ssh-target-registry'
import { isAuthError } from '../../ssh/connection/reconnect/ssh-reconnect-error-classification'
import type { SshConnectionManager } from '../../ssh/connection/ssh-connection-manager'
import {
  dropActiveOrcadTunnel,
  managedTunnelStillPaired,
  type ActiveOrcadTunnel
} from './orcad-managed-tunnel-active'

export type ResolveTunnelEnvironment = () =>
  | KnownRuntimeEnvironment
  | null
  | Promise<KnownRuntimeEnvironment | null>

export type OrcadManagedTunnelProbe = (
  environment: KnownRuntimeEnvironment,
  timeoutMs: number
) => Promise<boolean>

export type StaleForwardRecoveryDependencies = {
  active: Map<string, ActiveOrcadTunnel>
  forwards: SshPortForwardManager
  getManagerGeneration: () => number
  getConnectionManager: () => SshConnectionManager | null
  getTargetStore: () => ReturnType<typeof getSshTargetRegistryStore>
  inFlight: Map<string, Promise<void>>
  ownershipGenerations: Map<string, number>
  reopen: (environment: KnownRuntimeEnvironment, resolve: ResolveTunnelEnvironment) => Promise<void>
}

export class OrcadManagedStaleForwardRecovery {
  private readonly attempts = new WeakSet<Promise<void>>()

  constructor(private readonly dependencies: StaleForwardRecoveryDependencies) {}

  joinBuild(
    pending: Promise<void>,
    ensure: () => Promise<void>,
    retryJoined: boolean
  ): Promise<void> {
    return pending.then(
      () => (this.attempts.has(pending) ? ensure() : undefined),
      (error: unknown) =>
        retryJoined && !(error instanceof Error && isAuthError(error))
          ? ensure()
          : Promise.reject(error)
    )
  }

  recover(
    probe: OrcadManagedTunnelProbe,
    environment: KnownRuntimeEnvironment,
    resolve: ResolveTunnelEnvironment
  ): Promise<void> {
    const { active, forwards, getManagerGeneration, inFlight, ownershipGenerations, reopen } =
      this.dependencies
    const id = environment.id
    const access = getRuntimeSshAccess(environment)
    const connection =
      access && this.dependencies.getConnectionManager()?.getConnection(access.sshTargetId)
    const tunnel = active.get(id)
    if (
      !access ||
      !connection ||
      inFlight.has(id) ||
      connection.getState().status !== 'connected'
    ) {
      return Promise.resolve()
    }
    const transportGeneration = connection.getConnectGeneration()
    if (
      tunnel &&
      (tunnel.connection !== connection || tunnel.transportGeneration !== transportGeneration)
    ) {
      return Promise.resolve()
    }

    const ownership = ownershipGenerations.get(id) ?? 0
    const generation = getManagerGeneration()
    const expected = { environmentId: id, ...access }
    const current = async (forward: ActiveOrcadTunnel | undefined): Promise<boolean> => {
      const resolved = await resolve()
      return (
        getManagerGeneration() === generation &&
        (ownershipGenerations.get(id) ?? 0) === ownership &&
        active.get(id) === forward &&
        this.dependencies.getConnectionManager()?.getConnection(access.sshTargetId) ===
          connection &&
        connection.getState().status === 'connected' &&
        connection.getConnectGeneration() === transportGeneration &&
        managedTunnelStillPaired(
          environment,
          resolved,
          this.dependencies.getTargetStore()?.getTarget(access.sshTargetId),
          expected
        )
      )
    }
    const operation = (async () => {
      if (tunnel) {
        if ((await probe(environment, 3_000)) || !(await current(tunnel))) {
          return
        }
        await dropActiveOrcadTunnel(active, forwards, id, tunnel)
      }
      // A retry can arrive after an earlier attempt removed the listener but failed to bind it.
      if (await current(undefined)) {
        await reopen(environment, resolve)
      }
    })().finally(() => {
      if (inFlight.get(id) === operation) {
        inFlight.delete(id)
      }
    })
    this.attempts.add(operation)
    inFlight.set(id, operation)
    return operation
  }
}
