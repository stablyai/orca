import type { BrowserRouteProxyEndpoint } from '../../routing/sessions/browser-route-session-policy'
export type BrowserClientNetworkRouteAddress = { host: string; port: number; certificate?: string }

/** A route's listener is loopback-only; anything else would expose the tunnel to the LAN. */
export function assertBrowserClientNetworkRouteAddress(
  address: BrowserClientNetworkRouteAddress
): asserts address is BrowserRouteProxyEndpoint {
  if (
    address.host !== '127.0.0.1' ||
    !Number.isInteger(address.port) ||
    address.port < 1 ||
    address.port > 65_535
  ) {
    throw new Error('browser_client_network_route_address_invalid')
  }
}
