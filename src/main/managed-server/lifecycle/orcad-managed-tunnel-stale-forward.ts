import type { KnownRuntimeEnvironment } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { SshPortForwardManager } from '../../ssh/port-forwarding/ssh-port-forward'
import { dropActiveOrcadTunnel, type ActiveOrcadTunnel } from './orcad-managed-tunnel-active'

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
  inFlight: Map<string, Promise<void>>
  ownershipGenerations: Map<string, number>
  reopen: (environment: KnownRuntimeEnvironment, resolve: ResolveTunnelEnvironment) => Promise<void>
}

export function recoverStaleOrcadForward(
  dependencies: StaleForwardRecoveryDependencies,
  probe: OrcadManagedTunnelProbe,
  environment: KnownRuntimeEnvironment,
  resolve: ResolveTunnelEnvironment
): Promise<void> {
  const { active, forwards, getManagerGeneration, inFlight, ownershipGenerations, reopen } =
    dependencies
  const id = environment.id
  const tunnel = active.get(id)
  if (!tunnel || inFlight.has(id) || tunnel.connection.getState().status !== 'connected') {
    return Promise.resolve()
  }
  const ownership = ownershipGenerations.get(id) ?? 0
  const generation = getManagerGeneration()
  const current = (): boolean =>
    getManagerGeneration() === generation &&
    (ownershipGenerations.get(id) ?? 0) === ownership &&
    tunnel.connection.getState().status === 'connected' &&
    tunnel.connection.getConnectGeneration() === tunnel.transportGeneration
  const operation = (async () => {
    if (await probe(environment, 3_000)) {
      return
    }
    if (!(await resolve()) || !current() || active.get(id) !== tunnel) {
      return
    }
    await dropActiveOrcadTunnel(active, forwards, id, tunnel)
    if ((await resolve()) && current() && !active.has(id)) {
      await reopen(environment, resolve)
    }
  })().finally(() => {
    if (inFlight.get(id) === operation) {
      inFlight.delete(id)
    }
  })
  inFlight.set(id, operation)
  return operation
}
