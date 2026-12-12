import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { createOrchestrationEnvironmentTransport } from '../../ipc/runtime-environments/requests/orchestration-environment-transport'
import type { RuntimeConstructionDependencies } from '../../runtime/construction/runtime-construction-dependencies'
import type { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import {
  NO_SHARED_HOSTS,
  setSharedHosts
} from '../../../shared/remote-runtime/pairing/shared-host-keys'

type PairedEnvironmentRuntimeOptions = Required<
  Pick<
    RuntimeConstructionDependencies,
    'orchestrationEnvironmentTransport' | 'getPairedDeviceName' | 'getPairedDeviceAccount'
  >
>

/** Runtime options for this host's pairings: the servers it dials and the devices paired to it. */
export function createOrcadPairedEnvironmentOptions(relayPhonesToSavedServers = false): {
  runtimeOptions: PairedEnvironmentRuntimeOptions
  /** RPC owns the device registry and starts after the runtime; the result unbinds it. */
  bindRpc: (
    rpc: Pick<
      OrcaRuntimeRpcServer,
      'pairedDeviceName' | 'pairedDeviceTypist' | 'setMobileDesktopRelayHosts'
    >
  ) => () => void
} {
  let rpc: Pick<OrcaRuntimeRpcServer, 'pairedDeviceName' | 'pairedDeviceTypist'> | null = null
  // A headless host's own profile accepts no shares.
  setSharedHosts(NO_SHARED_HOSTS)
  return {
    runtimeOptions: {
      // A headless host is a Run home too; it places workers on its own paired servers (#36853).
      orchestrationEnvironmentTransport: createOrchestrationEnvironmentTransport(),
      getPairedDeviceName: (pairedDeviceId) => rpc?.pairedDeviceName(pairedDeviceId) ?? null,
      getPairedDeviceAccount: (pairedDeviceId, connectionClaim) =>
        rpc?.pairedDeviceTypist(pairedDeviceId, connectionClaim) ?? null
    },
    bindRpc: (server) => {
      rpc = server
      if (!relayPhonesToSavedServers) {
        return () => {}
      }
      let unbind: (() => void) | null = null
      let unbound = false
      // Phones paired here reach this host's saved servers through it, as through a desktop.
      // Loaded off the startup path: it pulls in the large server transport graph.
      void import('./orcad-relay-hosts')
        .then(({ createOrcadRelayHosts }) => {
          if (unbound) {
            return
          }
          const relayHosts = createOrcadRelayHosts(getAppEnvironment().getPath('userData'))
          server.setMobileDesktopRelayHosts(relayHosts.hosts)
          unbind = () => {
            server.setMobileDesktopRelayHosts(null)
            relayHosts.stop()
          }
        })
        .catch((error: unknown) => {
          console.warn('[orcad] Could not start the phone relay:', error)
        })
      return () => {
        unbound = true
        unbind?.()
      }
    }
  }
}
