import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { OrcadOptions } from '../serve-startup/orcad-start-contract'
import { orcadCandidateUncommitted } from '../host-lifecycle/orcad-supervisor-channel'
import { resolveOrcadWebClientRoot } from '../serve-startup/orcad-command-arguments'
import { findBundledWebClientRoot } from '../../../shared/web-client/bundled-web-client-root'
import { resolveOrcadInstallRoot } from './orcad-app-paths'
import {
  clearDesktopRuntimeFallbackPort,
  orcadWsPortOptions
} from '../serve-startup/orcad-ws-port-policy'

export function createOrcadRuntimeRpcServer(
  runtime: OrcaRuntimeService,
  userDataPath: string,
  options: OrcadOptions,
  bindHost: string,
  onRemoteRuntimeClientReady?: () => void
): OrcaRuntimeRpcServer {
  clearDesktopRuntimeFallbackPort(userDataPath)
  return new OrcaRuntimeRpcServer({
    runtime,
    userDataPath,
    enableWebSocket: true,
    fenceUntilCommitted: orcadCandidateUncommitted(),
    // Pin operator exposure across restarts; pairing must not silently widen a loopback bind.
    pinnedBindHost: bindHost,
    onRemoteRuntimeClientReady: onRemoteRuntimeClientReady && {
      notify: onRemoteRuntimeClientReady,
      includeForwardedPairings: Boolean(options.pairingAddress)
    },
    serveNetworkSources: {
      allowPublic: options.allowPublic === true,
      refusePublic: options.refusePublic === true,
      pairingAddress: options.pairingAddress ?? null
    },
    // A slot that ships the browser client serves its own, matching its version; else the launcher's.
    webClientRoot:
      findBundledWebClientRoot(resolveOrcadInstallRoot()) ??
      resolveOrcadWebClientRoot(options.webClientRoot),
    ...orcadWsPortOptions(options.port)
  })
}
