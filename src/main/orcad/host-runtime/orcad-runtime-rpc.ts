import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { OrcadOptions } from '../serve-startup/orcad-start-contract'
import { orcadCandidateUncommitted } from '../host-lifecycle/orcad-supervisor-channel'
import { resolveOrcadWebClientRoot } from '../serve-startup/orcad-command-arguments'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  ORCAD_WEB_CLIENT_DIR,
  ORCAD_WEB_CLIENT_FILES
} from '../../../shared/remote-runtime/orcad-distribution/orcad-web-client-artifacts'
import { WEB_CLIENT_INDEX_FILENAME } from '../../../shared/web-client/bundled-web-client-root'
import { resolveOrcadInstallRoot } from './orcad-app-paths'
import {
  clearDesktopRuntimeFallbackPort,
  orcadWsPortOptions
} from '../serve-startup/orcad-ws-port-policy'

/** The browser client this slot ships, matching its version; only its own listed, hashed files. */
function slotWebClientRoot(): string | undefined {
  const slot = resolveOrcadInstallRoot()
  const root = join(slot, ...ORCAD_WEB_CLIENT_DIR.split('/'))
  return existsSync(join(slot, ...ORCAD_WEB_CLIENT_FILES.split('/'))) &&
    existsSync(join(root, WEB_CLIENT_INDEX_FILENAME))
    ? root
    : undefined
}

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
    webClientRoot: slotWebClientRoot() ?? resolveOrcadWebClientRoot(options.webClientRoot),
    ...orcadWsPortOptions(options.port)
  })
}
