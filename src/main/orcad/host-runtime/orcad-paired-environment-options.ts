import { createOrchestrationEnvironmentTransport } from '../../runtime/environments/requests/orchestration-environment-transport'
import { lazyHostPoolRecipes } from '../../runtime/environments/pools/lazy-host-pool-recipes'
import { installHostPoolRecipes } from '../../runtime/orchestration/hosts/pools/host-pool-recipe-port'
import {
  keepServerSharedBotHosts,
  type ServerSharedBotHosts
} from '../../bots/shared-with-me/server-shared-bot-hosts'
import type { Store } from '../../persistence/loading-store/store'
import type { RuntimeConstructionDependencies } from '../../runtime/construction/runtime-construction-dependencies'
import type { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'

type PairedEnvironmentRuntimeOptions = Required<
  Pick<
    RuntimeConstructionDependencies,
    'orchestrationEnvironmentTransport' | 'getPairedDeviceName' | 'getPairedDeviceAccount'
  >
>

/** A headless host has no browser hosts to close: the request connection and its generation go. */
async function retireOrcadTransport(environmentId: string): Promise<void> {
  const [
    { advanceRuntimeEnvironmentTransportGeneration },
    { closeRemoteRuntimeRequestConnection }
  ] = await Promise.all([
    import('../../runtime/environments/connections/runtime-environment-transport-generation'),
    import('../../runtime/environments/connections/runtime-environment-request-connections')
  ])
  advanceRuntimeEnvironmentTransportGeneration(environmentId)
  closeRemoteRuntimeRequestConnection(environmentId)
}

/** Runtime options for this host's pairings: the servers it dials and the devices paired to it. */
export function createOrcadPairedEnvironmentOptions(
  /** Whose shares this host keeps; null in the desktop's backend, which installs its own. */
  sharedHostsOwner: { userDataPath: string; store: Store } | null,
  onEnvironmentVerified?: PairedEnvironmentRuntimeOptions['orchestrationEnvironmentTransport']['onEnvironmentVerified']
): {
  sharedHosts: ServerSharedBotHosts | null
  runtimeOptions: PairedEnvironmentRuntimeOptions
  /** RPC owns the device registry and starts after the runtime. */
  bindRpc: (rpc: Pick<OrcaRuntimeRpcServer, 'pairedDeviceName' | 'pairedDeviceTypist'>) => void
} {
  let rpc: Pick<OrcaRuntimeRpcServer, 'pairedDeviceName' | 'pairedDeviceTypist'> | null = null
  const sharedHosts = sharedHostsOwner
    ? keepServerSharedBotHosts(sharedHostsOwner.userDataPath, sharedHostsOwner.store)
    : null
  // A headless coordinator grows worker pools the same way the desktop does.
  installHostPoolRecipes(lazyHostPoolRecipes(retireOrcadTransport))
  return {
    sharedHosts,
    runtimeOptions: {
      // A headless host is a Run home too; it places workers on its own paired servers (#36853).
      orchestrationEnvironmentTransport: {
        ...createOrchestrationEnvironmentTransport(),
        ...(onEnvironmentVerified ? { onEnvironmentVerified } : {})
      },
      getPairedDeviceName: (pairedDeviceId) => rpc?.pairedDeviceName(pairedDeviceId) ?? null,
      getPairedDeviceAccount: (pairedDeviceId, connectionClaim) =>
        rpc?.pairedDeviceTypist(pairedDeviceId, connectionClaim) ?? null
    },
    bindRpc: (server) => {
      rpc = server
    }
  }
}
