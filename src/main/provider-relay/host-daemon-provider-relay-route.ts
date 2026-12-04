import type { Bot } from '../../shared/bot-types'
import { nativeChatIdleStopMs } from '../../shared/native-chat/settings/native-chat-idle-stop'
import { configureKeptToolGrants } from '../bots/tool-relay/kept-tool-grants'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { isWslHostOrcadProcess } from '../wsl/filesystem/wsl-guest-windows-drive-path'
import { trackManagedProviderRelayOwnership } from './provider-relay-ownership'
import { installProviderRelayRoute } from './provider-relay-route'

type DaemonRelayHost = {
  current: () => DaemonClient | null
  all: () => DaemonClient[]
  runtimeDir: () => string | null
  newerUnreachable: (instance: string) => boolean
  ensureLazy: (runtimeDir: string | null) => Promise<DaemonClient | null>
  adoptLazy: (runtimeDir: string | null) => Promise<DaemonClient[]>
}

export type HostDaemonProviderRelayRouteOptions = {
  /** Settles once the daemon provider is installed, or its start failed. */
  daemonReady: () => Promise<unknown>
  appVersion: string
  settings: () => { readonly nativeChatIdleStopMinutes?: unknown } | null | undefined
  bots: () => readonly Pick<Bot, 'id' | 'folder' | 'hostMcpServers'>[] | null
  /** Managed-stop admission fence for fresh relayed launches. */
  admitSpawn?: () => Promise<() => void>
  platform?: NodeJS.Platform
  isWslHost?: () => boolean
}

/**
 * Chats on a POSIX headless host (`orca serve` or SSH `orcad`) run under the host's terminal
 * daemon, so they outlive a restart or update of the host. Install before the chat journal opens:
 * with no route, every kept chat reads as gone. Windows headless hosts and WSL hosts stay gated
 * until their explicit host-chat stop paths are ready.
 */
export function installHostDaemonProviderRelayRoute(
  host: HostDaemonProviderRelayRouteOptions
): boolean {
  const platform = host.platform ?? process.platform
  const isWslHost = host.isWslHost ?? isWslHostOrcadProcess
  if (platform === 'win32' || isWslHost()) {
    return false
  }
  trackManagedProviderRelayOwnership()
  // Loaded on first use, so the chat-journal startup that installs this doesn't import the daemon.
  let loaded: DaemonRelayHost | null = null
  let loading: Promise<DaemonRelayHost> | null = null
  const ready = async (): Promise<DaemonRelayHost> => {
    loading ??= Promise.all([
      import('../daemon/providers/lifecycle/daemon-provider-state'),
      import('../daemon/providers/routing/daemon-newer-protocol-relay-clients'),
      import('../daemon/provider-relay/lazy-relay-daemon-host')
    ])
      .then(([state, newer, lazy]) => {
        loaded = {
          current: state.getProviderRelayHostClient,
          all: state.getProviderRelayHostClients,
          runtimeDir: () => state.getDaemonEndpointFacts()?.runtimeDir ?? null,
          newerUnreachable: newer.newerDaemonUnreachable,
          // Headless hosts must survive SSH logout; never bind lazy relays to macOS GUI sessions.
          ensureLazy: (runtimeDir) =>
            lazy.ensureLazyRelayClient(runtimeDir, undefined, { macosLoginSessionWatch: false }),
          adoptLazy: (runtimeDir) => lazy.adoptExistingLazyRelayClients(runtimeDir)
        }
        return loaded
      })
      .catch((error: unknown) => {
        loading = null
        throw error
      })
    await host.daemonReady().catch(() => {})
    return loading
  }
  installProviderRelayRoute({
    current: async () => {
      const relayHost = await ready()
      const primary = relayHost.current()
      if (!primary) {
        return null
      }
      if (primary.getDaemonIdentity()?.providerRelay) {
        return primary
      }
      return relayHost.ensureLazy(relayHost.runtimeDir())
    },
    all: async () => {
      const relayHost = await ready()
      const clients = relayHost.all().filter((client) => client.getDaemonIdentity()?.providerRelay)
      const lazyClients = await relayHost.adoptLazy(relayHost.runtimeDir())
      return [...lazyClients.filter((client) => !clients.includes(client)), ...clients]
    },
    appVersion: host.appVersion,
    idleStopMs: () => nativeChatIdleStopMs(host.settings()),
    // Asked only about a daemon start `all` listed, so the modules are loaded by then.
    heldByNewerOrca: (instance) => loaded?.newerUnreachable(instance) ?? false,
    ...(host.admitSpawn ? { admitSpawn: host.admitSpawn } : {})
  })
  configureKeptToolGrants({ bots: host.bots })
  return true
}

/** Relayed chats are handed back to the daemon, which keeps them; the daemon disconnect runs after. */
export async function stopHostStructuredAgentSessionsWithRelayHandback(): Promise<void> {
  const { stopStructuredAgentSessionRuntime } =
    await import('../runtime/agent-session/installation/structured-agent-session-runtime')
  const { setStructuredAgentSessionTeardownTrigger } =
    await import('../runtime/agent-session/installation/structured-agent-session-runtime-teardown')
  const { beginProviderRelayQuit, providerRelayDetachesSettled } =
    await import('./app-provider-relays')
  setStructuredAgentSessionTeardownTrigger('quit')
  // From here a dropped daemon stream means quit: teardown detaches relays instead of closing them.
  beginProviderRelayQuit()
  // Cleanups run one at a time with the daemon disconnect last, so every detach (a shared server's
  // hand-off too, which settles after the runtime stops) lands before it.
  const shutdown = stopStructuredAgentSessionRuntime({ trigger: 'quit' })
  const detachesSettled = providerRelayDetachesSettled(shutdown)
  try {
    await shutdown
  } finally {
    await detachesSettled
  }
}
