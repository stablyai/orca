import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { getPreferredPairedRuntimeConnection } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  listEnvironments,
  resolveEnvironment
} from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  pairedOrchestrationPeers,
  type OrchestrationEnvironmentTransport
} from '../../../runtime/orchestration/federation/environment-transport'
import { onRemoteRuntimeConnectionReady } from '../connections/runtime-environment-connection-ready'
import { onRuntimeEnvironmentRemoved } from '../catalog/runtime-environment-removal-hooks'

/** Dials this host's paired servers for cross-server orchestration; host-free, so desktop and orcad share it. */
export function createOrchestrationEnvironmentTransport(): OrchestrationEnvironmentTransport {
  // Read per call: the desktop settles userData casing only after app.setName.
  const registryRoot = (): string => getAppEnvironment().getPath('userData')
  return {
    onEnvironmentReady: onRemoteRuntimeConnectionReady,
    resolve: async (selector) => {
      const environment = await resolveEnvironment(registryRoot(), selector)
      const connection = getPreferredPairedRuntimeConnection(environment)
      return {
        environmentId: environment.id,
        name: environment.name,
        ...pairedOrchestrationPeers(connection.hostPublicKeyB64, connection.credential.deviceToken),
        pairingRevision: environment.pairingRevision ?? environment.createdAt
      }
    },
    list: async () =>
      (await listEnvironments(registryRoot())).map((environment) => ({
        environmentId: environment.id,
        name: environment.name
      })),
    hasEnvironment: async (environmentId) =>
      (await listEnvironments(registryRoot())).some(
        (environment) => environment.id === environmentId
      ),
    onEnvironmentRemoved: onRuntimeEnvironmentRemoved,
    // Loaded on first dial: the routing graph is large and most hosts never place remote workers.
    call: async (selector, method, params, timeoutMs, envelope, expectedPairingRevision, send) => {
      if (send?.readyOnly) {
        const environment = await resolveEnvironment(registryRoot(), selector)
        const connection = getPreferredPairedRuntimeConnection(environment)
        const { isRemoteRuntimeConnectionReady } =
          await import('../connections/runtime-environment-request-connections')
        if (!isRemoteRuntimeConnectionReady(environment.id, connection)) {
          return {
            id: '',
            ok: false,
            error: {
              code: 'runtime_unavailable',
              message: 'Paired server is not currently connected.'
            }
          }
        }
      }
      return (await import('./runtime-environment-transport-routing')).callRuntimeEnvironment(
        registryRoot(),
        selector,
        method,
        params,
        timeoutMs,
        expectedPairingRevision,
        envelope,
        send && {
          ...(send.prepareRequest ? { prepareRequest: send.prepareRequest } : {}),
          ...(send.prepareGuard ? { prepareGuard: send.prepareGuard } : {}),
          ...(send.expectedRuntimeId === undefined
            ? {}
            : { expectedEnvironmentRuntimeId: send.expectedRuntimeId }),
          ...(send.readyOnly
            ? { background: true, preparation: { wslStart: 'never' as const, background: true } }
            : {})
        }
      )
    }
  }
}
