import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type {
  MobileRelayStatus,
  MobileRelayStatusPublisher
} from '#shared/remote-runtime/relay/mobile-relay-status'
import {
  installRelayHost,
  type RelayHost,
  type RelayHostOptions
} from '../runtime/mobile-cloud-relay/relay-host-install'
import type { OrcaRuntimeRpcServer } from '../runtime/rpc/server/runtime-rpc'
import type { BackendServiceCleanup } from '../backend/service-composition'

export type RelayNetwork = Pick<RelayHostOptions, 'whenNetworkReady' | 'proxySession'>

export type OrcadRelay = Pick<RelayHost, 'accountChanged' | 'signOutStarted' | 'stop'> & {
  start: (
    rpc: OrcaRuntimeRpcServer,
    network?: RelayNetwork,
    publishStatus?: MobileRelayStatusPublisher
  ) => void
}

/**
 * orcad's relay, as its own Orca account and keys, so phones reach it without a direct path.
 * Created before the account so its sign-in and sign-out hooks always find it.
 */
export function createOrcadRelay(
  registerCleanup: (cleanup: BackendServiceCleanup) => void,
  install: typeof installRelayHost = installRelayHost
): OrcadRelay {
  let host: RelayHost | null = null
  let stopping = false
  let lastStatus: MobileRelayStatus | null = null
  const stop = (): void => {
    stopping = true
    host?.stop()
  }
  return {
    stop,
    accountChanged: () => {
      if (!stopping) {
        host?.accountChanged()
      }
    },
    signOutStarted: () => host?.signOutStarted(),
    // Call after RPC starts and automations register their cleanups: cleanups run newest first, so
    // the fence comes before both.
    start: (rpc, network, publishStatus) => {
      const app = getAppEnvironment()
      const started = install({
        runtimeRpc: rpc,
        userDataPath: app.getPath('userData'),
        appVersion: app.getVersion(),
        whenNetworkReady: network?.whenNetworkReady ?? Promise.resolve(),
        proxySession: network?.proxySession,
        isFenced: () => stopping,
        onStatus:
          publishStatus ??
          ((status) => {
            if (status !== lastStatus) {
              lastStatus = status
              console.error(`[orcad] relay ${status}`)
            }
          })
      })
      host = started
      registerCleanup(() => {
        stopping = true
        started.fence()
        started.stop()
      })
    }
  }
}
