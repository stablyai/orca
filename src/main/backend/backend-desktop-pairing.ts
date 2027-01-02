import { prepareRuntimeEnvironmentBrowserPlacement } from '../runtime/environments/browser-hosting/prepare-browser-placement'
import { getRuntimeEnvironmentRegistryRoot } from '../runtime/environments/catalog/runtime-environment-registry-root'
import type { backendPlacementHost } from './backend-browser-commands'
import type { createHostedBrowserSockets } from './backend-hosted-browser'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { OrcaRuntimeRpcServer } from '../runtime/rpc/server/runtime-rpc'
import { providePairedDesktopComputerName } from '../runtime/environments/connections/paired-desktop-account-declaration'
import {
  createRuntimeEnvironmentMobileRelayHosts,
  retireMobileDesktopRelayEnvironment
} from '../runtime/environments/mobile-relay/runtime-environment-mobile-relay-hosts'
import { setSavedServerDesktopRetirement } from '../runtime/environments/saved-runtime-environments'
import { onRuntimeEnvironmentStatusPublished } from '../runtime/environments/status/runtime-environment-status-owner'
import { trackRuntimeEnvironmentVerifiedTransitions } from '../runtime/environments/status/runtime-environment-verified-transitions'

import { executionHostPushCoverage } from '../notifications/execution-host-push-coverage'

function onEnvironmentVerified(listener: (environmentId: string) => void): () => void {
  return onRuntimeEnvironmentStatusPublished(trackRuntimeEnvironmentVerifiedTransitions(listener))
}

export function createDesktopPairing(
  host: ReturnType<typeof backendPlacementHost>,
  pages: ReturnType<typeof createHostedBrowserSockets>
) {
  return {
    onEnvironmentVerified,
    executionHostPushCoverage,
    bindDesktopPairing(runtime: OrcaRuntimeService, store: Store, rpc: OrcaRuntimeRpcServer): void {
      providePairedDesktopComputerName(() => runtime.parts.host.readMachineName())
      setSavedServerDesktopRetirement({
        retireMobileDesktopRelayEnvironment,
        retireBrowserClientHost: host.retireBrowserClientHost,
        heldBrowserEnvironments: pages.heldBrowserEnvironments
      })
      pages.restoreHeldServers()
      rpc.setMobileDesktopRelayHosts({
        ...createRuntimeEnvironmentMobileRelayHosts(
          () => store,
          (server, enabled) =>
            prepareRuntimeEnvironmentBrowserPlacement(
              getRuntimeEnvironmentRegistryRoot(),
              {
                selector: server.environmentId,
                expectedPairingRevision: server.pairingRevision,
                preference: 'auto',
                requireStatus: true,
                enabled
              },
              async () => host
            )
        ),
        hostsBrowserPage: pages.hostsBrowserPage,
        browserHostClientId: pages.browserHostClientId
      })
    }
  }
}
