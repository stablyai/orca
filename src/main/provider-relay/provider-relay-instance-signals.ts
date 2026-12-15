import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { newerDaemonRelayClientInstance } from '../daemon/providers/routing/daemon-newer-protocol-relay-clients'

const CONNECT_WAIT_MS = 1_000

/**
 * Who waits to hear that a daemon start is reachable again, by its hello nonce. Each client is
 * watched once; a completed hello wakes only the watchers of the start it reached. A relay's
 * attach and exit events go only to the client attached to it, which a run still waiting on its
 * start never has here, so a hello is the one signal such a run can get.
 */
const watchers = new Map<string, Set<() => void>>()
const watched = new WeakSet<DaemonClient>()

export function watchProviderRelayInstance(instance: string, wake: () => void): () => void {
  const set = watchers.get(instance) ?? new Set<() => void>()
  set.add(wake)
  watchers.set(instance, set)
  return () => {
    set.delete(wake)
    if (set.size === 0 && watchers.get(instance) === set) {
      watchers.delete(instance)
    }
  }
}

export function watchProviderRelayClient(client: DaemonClient): void {
  if (watched.has(client)) {
    return
  }
  watched.add(client)
  client.connectedListeners.add(() => {
    const instance = client.getDaemonIdentity()?.launchNonce
    for (const wake of (instance ? watchers.get(instance) : undefined) ?? []) {
      wake()
    }
  })
}

/** The connected client whose hello names this daemon start, if any answers in time. */
export async function providerRelayInstanceClient(
  all: () => Promise<DaemonClient[]>,
  instance: string,
  waitMs: number
): Promise<DaemonClient | null> {
  const clients = await withTimeout(
    all().catch(() => []),
    waitMs,
    []
  )
  for (const client of clients) {
    watchProviderRelayClient(client)
  }
  const named = (client: DaemonClient) => client.getDaemonIdentity()?.launchNonce === instance
  const found = clients.find(named)
  if (found) {
    return found
  }
  // A client not connected yet has no hello to read; give each one short connect. A newer daemon
  // known to be another start stays unconnected: only one a chat here names is ever connected.
  const waiting = clients.filter(
    (client) =>
      client.getDaemonIdentity() === null &&
      (newerDaemonRelayClientInstance(client) ?? instance) === instance
  )
  await Promise.all(
    waiting.map((client) =>
      client.ensureConnectedWithin(Math.min(waitMs, CONNECT_WAIT_MS)).catch(() => {})
    )
  )
  return waiting.find(named) ?? null
}
