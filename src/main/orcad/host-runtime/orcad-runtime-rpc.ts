import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { desktopRuntimeRpcOptions } from '../../runtime/rpc/server/desktop-runtime-rpc-options'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { OrcadOptions } from '../serve-startup/orcad-start-contract'
import { orcadCandidateUncommitted } from '../host-lifecycle/orcad-supervisor-channel'
import { resolveOrcadWebClientRoot } from '../serve-startup/orcad-command-arguments'
import {
  clearDesktopRuntimeFallbackPort,
  orcadWsPortOptions
} from '../serve-startup/orcad-ws-port-policy'

/** Lets workers join through this RPC once it listens. */
class OrcadRuntimeRpcServer extends OrcaRuntimeRpcServer {
  constructor(
    options: ConstructorParameters<typeof OrcaRuntimeRpcServer>[0],
    private readonly joinUserDataPath: string
  ) {
    super(options)
  }

  override async start(): Promise<void> {
    await super.start()
    void import('../../runtime/orchestration/worker-join/worker-join-host-install').then((m) =>
      m.installWorkerJoinHostFromRpc(this, this.joinUserDataPath)
    )
  }
}

export function createOrcadRuntimeRpcServer(
  runtime: OrcaRuntimeService,
  userDataPath: string,
  options: OrcadOptions,
  bindHost: string | null,
  onRemoteRuntimeClientReady?: () => void
): OrcaRuntimeRpcServer {
  if (bindHost === null) {
    const app = getAppEnvironment()
    return new OrcaRuntimeRpcServer({
      runtime,
      userDataPath,
      ...desktopRuntimeRpcOptions(app.isPackaged(), app.getAppPath(), process.env)
    })
  }
  clearDesktopRuntimeFallbackPort(userDataPath)
  return new OrcadRuntimeRpcServer(
    {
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
      webClientRoot: resolveOrcadWebClientRoot(options.webClientRoot),
      ...orcadWsPortOptions(options.port)
    },
    userDataPath
  )
}
