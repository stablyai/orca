import type { DaemonClient } from '../../transport/client/daemon-client'

// Process-wide, so connections of different daemon clients still order in time.
let lastConnectionOrdinal = 0
const ordinalByClient = new WeakMap<DaemonClient, number>()

/** Numbers each authenticated connection of `client` as its hello completes. */
export function trackDaemonConnectionOrdinal(client: DaemonClient): void {
  client.connectedListeners.add(() => ordinalByClient.set(client, ++lastConnectionOrdinal))
}

/** Order of the client's newest authenticated connection, live or lost. */
export function daemonConnectionOrdinal(client: DaemonClient): number | undefined {
  return ordinalByClient.get(client)
}
