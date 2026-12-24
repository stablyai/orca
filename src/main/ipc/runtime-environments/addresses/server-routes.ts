import type { PairedRuntimeConnection } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import type { SavedServerAddresses } from './server-address-store'

export type RoutedServer = { connection: PairedRuntimeConnection; saved: SavedServerAddresses }

/** Host key and paired address → the address in use, for servers not on their paired one. */
const routes = new Map<string, string>()

export const routeKey = (connection: PairedRuntimeConnection): string =>
  `${connection.hostPublicKeyB64}\n${connection.endpoint}`

export function routedEndpoint(connection: PairedRuntimeConnection): string | null {
  return routes.get(routeKey(connection)) ?? null
}

export function endpointOf({ connection, saved }: RoutedServer, addressId: string): string | null {
  const address = saved.addresses.find(({ id }) => id === addressId)
  return address ? (address.endpoint ?? connection.endpoint) : null
}

/** True when the server is dialed somewhere else than before. */
export function setRoute(server: RoutedServer, addressId: string): boolean {
  const key = routeKey(server.connection)
  const before = routes.get(key)
  const endpoint = endpointOf(server, addressId)
  if (!endpoint || endpoint === server.connection.endpoint) {
    routes.delete(key)
  } else {
    routes.set(key, endpoint)
  }
  return routes.get(key) !== before
}

export function clearRoute(connection: PairedRuntimeConnection): void {
  routes.delete(routeKey(connection))
}
