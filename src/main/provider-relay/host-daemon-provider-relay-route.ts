import type { Bot } from '../../shared/bot-types'
import { nativeChatIdleStopMs } from '../../shared/native-chat/settings/native-chat-idle-stop'
import { configureKeptToolGrants } from '../bots/tool-relay/kept-tool-grants'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { installProviderRelayRoute } from './provider-relay-route'

type DaemonRelayClients = {
  current: () => DaemonClient | null
  all: () => DaemonClient[]
  newerUnreachable: (instance: string) => boolean
}

/**
 * Chats on a headless host (`orca serve`, orcad on an SSH host or in WSL) run under the host's
 * terminal daemon too, so they outlive a restart or update of the host. Install it before the chat
 * journal opens: with no route, every kept chat reads as gone. Windows daemons don't relay (no
 * `providerRelay` in their hello), so those hosts keep today's launch.
 */
export function installHostDaemonProviderRelayRoute(host: {
  /** Settles once the daemon provider is installed, or its start failed. */
  daemonReady: () => Promise<unknown>
  appVersion: string
  settings: () => { readonly nativeChatIdleStopMinutes?: unknown } | null | undefined
  bots: () => readonly Pick<Bot, 'id' | 'folder' | 'hostMcpServers'>[] | null
  admitSpawn?: () => Promise<() => void>
}): void {
  if (process.platform === 'win32') {
    return
  }
  // Loaded on first use, so the chat-journal startup that installs this doesn't import the daemon.
  let loaded: DaemonRelayClients | null = null
  let loading: Promise<DaemonRelayClients> | null = null
  const ready = async (): Promise<DaemonRelayClients> => {
    loading ??= Promise.all([
      import('../daemon/providers/lifecycle/daemon-provider-state'),
      import('../daemon/providers/routing/daemon-newer-protocol-relay-clients')
    ]).then(
      ([state, newer]) =>
        (loaded = {
          current: state.getProviderRelayHostClient,
          all: state.getProviderRelayHostClients,
          newerUnreachable: newer.newerDaemonUnreachable
        })
    )
    await host.daemonReady().catch(() => {})
    return loading
  }
  installProviderRelayRoute({
    current: async () => (await ready()).current(),
    all: async () => (await ready()).all(),
    appVersion: host.appVersion,
    idleStopMs: () => nativeChatIdleStopMs(host.settings()),
    // Asked only about a daemon start `all` listed, so the modules are loaded by then.
    heldByNewerOrca: (instance) => loaded?.newerUnreachable(instance) ?? false,
    ...(host.admitSpawn ? { admitSpawn: host.admitSpawn } : {})
  })
  configureKeptToolGrants({ bots: host.bots })
}
