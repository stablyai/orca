import type { ConnectionState } from '../transport/connection/connection-state'
import type { RelayHostReachability } from '../transport/relay/relay-host-reachability'
import type { WatchHost, WatchReply } from './watch-contract'

/** Android links a no-op module, so a linked module there must not open host RPC. */
export function watchGatewayEnabled(os: string, nativeModule: unknown): boolean {
  return os === 'ios' && nativeModule != null
}

export function watchHostConnection(entry: {
  state: ConnectionState
  pairingRejected?: boolean
  relayHostReachability?: RelayHostReachability
}): WatchHost['connection'] {
  if (entry.state === 'connected') {
    return 'connected'
  }
  if (entry.state === 'disconnected' || entry.state === 'auth-failed' || entry.pairingRejected) {
    return 'offline'
  }
  if (entry.relayHostReachability && entry.relayHostReachability !== 'connecting') {
    return 'offline'
  }
  return 'connecting'
}

export const WATCH_CONNECTING_OFFLINE_AFTER_MS = 45_000

export function createWatchConnectingTracker(options: {
  timeoutMs?: number
  onExpire: () => void
}) {
  const timeoutMs = options.timeoutMs ?? WATCH_CONNECTING_OFFLINE_AFTER_MS
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const stale = new Set<string>()

  function clear(hostId: string) {
    const timer = timers.get(hostId)
    if (timer !== undefined) {
      clearTimeout(timer)
      timers.delete(hostId)
    }
    stale.delete(hostId)
  }

  return {
    sync(hosts: ReadonlyArray<Pick<WatchHost, 'hostId' | 'connection'>>) {
      const seen = new Set<string>()
      for (const host of hosts) {
        seen.add(host.hostId)
        if (host.connection === 'connecting') {
          if (!stale.has(host.hostId) && !timers.has(host.hostId)) {
            timers.set(
              host.hostId,
              setTimeout(() => {
                timers.delete(host.hostId)
                stale.add(host.hostId)
                options.onExpire()
              }, timeoutMs)
            )
          }
        } else {
          clear(host.hostId)
        }
      }
      for (const hostId of [...timers.keys(), ...stale]) {
        if (!seen.has(hostId)) {
          clear(hostId)
        }
      }
    },
    connectionOf(host: Pick<WatchHost, 'hostId' | 'connection'>): WatchHost['connection'] {
      return host.connection === 'connecting' && stale.has(host.hostId)
        ? 'offline'
        : host.connection
    },
    hostsOf<T extends WatchHost & { client?: unknown }>(hosts: Iterable<T>): WatchHost[] {
      return [...hosts].map(({ client: _client, ...host }) => ({
        ...host,
        connection:
          host.connection === 'connecting' && stale.has(host.hostId) ? 'offline' : host.connection
      }))
    },
    stop() {
      for (const timer of timers.values()) {
        clearTimeout(timer)
      }
      timers.clear()
      stale.clear()
    }
  }
}

export function subscribeWatchCommands(
  options: {
    subscribeCommands: (
      onCommand: (event: { replyToken: string; command: unknown }) => void
    ) => () => void
    sendReply: (replyToken: string, reply: WatchReply) => void
  },
  handle: (command: unknown) => Promise<WatchReply>
): () => void {
  return options.subscribeCommands((event) => {
    void handle(event.command).then(
      (reply) => options.sendReply(event.replyToken, reply),
      () =>
        options.sendReply(event.replyToken, {
          v: 1,
          id: 'invalid',
          ok: false,
          reason: 'unavailable'
        })
    )
  })
}
