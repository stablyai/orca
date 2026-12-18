import { app } from 'electron'
import { nativeChatIdleStopMs } from '../../../shared/native-chat/settings/native-chat-idle-stop'
import { configureKeptToolGrants } from '../../bots/tool-relay/kept-tool-grants'
import { getDaemonRuntimeDirPath } from '../../daemon/launch/daemon-launch-paths'
import { reportDaemonPtyCwdVerdict } from '../../daemon/observability/daemon-adoption-telemetry-event'
import { wrapProviderOwnerInTerminalScope } from '../../daemon/process-scopes/terminal-scopes-runtime'
import {
  adoptExistingLazyRelayClients,
  currentLazyRelayClient,
  ensureLazyRelayClient
} from '../../daemon/provider-relay/lazy-relay-daemon-host'
import {
  ensureDaemonPtyProviderInitialized,
  getCurrentDaemonLastAuthenticatedIdentity,
  getDaemonEndpointFacts,
  getDaemonProvider,
  getInFlightDaemonProviderInit,
  getProviderProcessHostClient,
  getProviderRelayHostClient,
  getProviderRelayHostClients,
  isDeferredDaemonInitPending
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import { newerDaemonUnreachable } from '../../daemon/providers/routing/daemon-newer-protocol-relay-clients'
import {
  installProviderOwnerScope,
  installProviderProcessHost
} from '../../provider-process/provider-process-spawn'
import { installProviderRelayRoute } from '../../provider-relay/app-provider-relays'
import { connectedRelayClient } from '../../provider-relay/provider-relay-connected-client'
import { mainProcessState as state } from '../main-process-state'

function readRelayRuntimeDir(): string | null {
  const activeDir = getDaemonEndpointFacts()?.runtimeDir ?? null
  if (activeDir) {
    return activeDir
  }
  try {
    return getDaemonRuntimeDirPath()
  } catch {
    return null
  }
}

export function installDesktopDaemonProviderRoutes(): void {
  if (process.platform === 'darwin' && !state.isServeMode) {
    installProviderProcessHost(
      async () => {
        await state.localPtyProviderStartupReady
        await ensureDaemonPtyProviderInitialized()
        const primary = getProviderProcessHostClient()
        if (!primary) {
          return null
        }
        let identity = primary.getDaemonIdentity()
        if (identity === null) {
          const lastIdentity = getCurrentDaemonLastAuthenticatedIdentity()
          if (lastIdentity !== null && !lastIdentity.providerSpawn) {
            return ensureLazyRelayClient(getDaemonEndpointFacts()?.runtimeDir ?? null)
          }
          identity = (await connectedRelayClient(primary))?.getDaemonIdentity() ?? null
          if (identity === null && lastIdentity?.providerSpawn) {
            return primary
          }
        }
        if (identity?.providerSpawn) {
          return primary
        }
        return ensureLazyRelayClient(getDaemonEndpointFacts()?.runtimeDir ?? null)
      },
      (verdict) => {
        void reportDaemonPtyCwdVerdict({
          ...verdict,
          pidPath: getDaemonEndpointFacts()?.pidPath ?? null
        })
      },
      {
        needsColdStart: () => !getDaemonProvider() && isDeferredDaemonInitPending(),
        prepareHost: async () => {
          await state.localPtyProviderStartupReady
          await ensureDaemonPtyProviderInitialized()
        }
      }
    )
  }
  if (process.platform === 'linux' && !state.isServeMode) {
    // Agents this app launches itself join an unbound slice once the daemon's terminal slice exists.
    installProviderOwnerScope((file, args, env) =>
      wrapProviderOwnerInTerminalScope(file, args, env)
    )
  }
  // Chat agents run under the terminal daemon so they outlive a restart.
  if (!state.isServeMode) {
    installProviderRelayRoute({
      current: async (mode) => {
        await state.localPtyProviderStartupReady
        if (mode === 'existing-only') {
          await getInFlightDaemonProviderInit()
          return currentLazyRelayClient() ?? getProviderRelayHostClient()
        }
        await ensureDaemonPtyProviderInitialized()
        const primary = getProviderRelayHostClient()
        if (!primary) {
          return null
        }
        let identity = primary.getDaemonIdentity()
        if (identity === null) {
          const lastIdentity = getCurrentDaemonLastAuthenticatedIdentity()
          if (lastIdentity !== null && !lastIdentity.providerRelay) {
            return ensureLazyRelayClient(getDaemonEndpointFacts()?.runtimeDir ?? null)
          }
          identity = (await connectedRelayClient(primary))?.getDaemonIdentity() ?? null
          if (identity === null && lastIdentity?.providerRelay) {
            return primary
          }
        }
        if (identity?.providerRelay) {
          return primary
        }
        return ensureLazyRelayClient(getDaemonEndpointFacts()?.runtimeDir ?? null)
      },
      all: async () => {
        await state.localPtyProviderStartupReady
        await getInFlightDaemonProviderInit()
        // Preserve disconnected clients (reconnecting adapters and newer-protocol daemons) so liveness can connect them.
        const clients = getProviderRelayHostClients().filter((client) => {
          const identity = client.getDaemonIdentity()
          return identity === null || identity.providerRelay === true
        })
        const lazyClients = await adoptExistingLazyRelayClients(readRelayRuntimeDir())
        return [...lazyClients.filter((client) => !clients.includes(client)), ...clients]
      },
      appVersion: app.getVersion(),
      idleStopMs: () => nativeChatIdleStopMs(state.store?.getSettings()),
      heldByNewerTopo: (instance) => newerDaemonUnreachable(instance)
    })
    // Bots' tool grants kept by the daemon for agents that outlive the app; deleted bots' are dropped.
    configureKeptToolGrants({ bots: () => state.store?.getBots() ?? null })
  }
}
