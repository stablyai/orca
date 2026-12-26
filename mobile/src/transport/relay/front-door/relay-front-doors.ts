// Both reach the same relay edge. Compiled in, never learned: no offer, relay or network can add a host.
export const RELAY_FRONT_DOOR_HOSTS: readonly string[] = [
  'edge.relay.orca.dev',
  'cn.relay.orca.dev'
]

/** The same dial at our other front door; null for any other origin (self-hosted, staging, a cell). */
export function otherRelayFrontDoorUrl(url: string): string | null {
  const host = relayFrontDoorHost(url)
  const other = RELAY_FRONT_DOOR_HOSTS.find((candidate) => candidate !== host)
  return host && other ? url.replace(`wss://${host}/`, `wss://${other}/`) : null
}

export function relayFrontDoorHost(url: string): string | null {
  return RELAY_FRONT_DOOR_HOSTS.find((host) => url.startsWith(`wss://${host}/`)) ?? null
}
