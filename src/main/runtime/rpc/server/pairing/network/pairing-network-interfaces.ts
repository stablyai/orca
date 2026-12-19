import { isIP } from 'node:net'
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os'
import {
  isVirtualBridgeInterface,
  selectAutoAdvertisedPairingAddress
} from '../../../../../../shared/remote-runtime/pairing/pairing-address-auto-selection'
import { isLinkLocalAddress } from '../../../../../../shared/network/link-local-address'
import { isPairingWildcardHostname } from '../../../../../../shared/network/pairing-url'
import { classifyRemotePairingHostname } from '../../../../../../shared/remote-runtime/pairing/remote-pairing-address'
import { isTailnetIPv4Address } from '../../../../../../shared/network/tailnet-address'
import { getWindowsDefaultRouteInterfaceNames } from './windows-default-route-interfaces'
import { getLinuxUsbTetherInterfaceNames } from './linux-usb-tether-interfaces'

export type NetworkInterface = {
  name: string
  address: string
  hasDefaultRoute?: boolean
  tunnel?: boolean
  tailscale?: boolean
}

// VPN/TUN adapters by their usual names on macOS, Linux and Windows.
const TUNNEL_INTERFACE_NAME_PATTERN =
  /^(?:utun|tun|tap|wg|ppp|ipsec|gpd)\d+$|^zt[0-9a-z]{8}$|^(?:ZeroTier One|OpenVPN|SSLCon|NordLynx|CloudflareWARP|Mullvad|ProtonVPN)\b|(?:^|[\s_-])tun\d*$/i
const NO_HARDWARE_ADDRESS = '00:00:00:00:00:00'

/**
 * A layer-3 tunnel has no hardware address on any platform, which also catches a TUN with a
 * custom name; real Wi-Fi and Ethernet adapters always have one. Windows TUN adapters can hold the
 * default route, so route evidence alone would advertise them.
 */
export function isTunnelPairingInterface(name: string, mac: string): boolean {
  return mac === NO_HARDWARE_ADDRESS || TUNNEL_INTERFACE_NAME_PATTERN.test(name)
}

/**
 * Twingate, WARP and carriers also use 100.64/10, and macOS names every VPN utunN, so a Tailscale
 * adapter is one Tailscale named (tailscale0, Tailscale) or one holding its fd7a:115c:a1e0::/48 address.
 */
function isTailscaleAdapter(name: string, addrs: readonly NetworkInterfaceInfo[]): boolean {
  return (
    /^tailscale/i.test(name) ||
    addrs.some(
      (addr) => addr.family === 'IPv6' && addr.address.toLowerCase().startsWith('fd7a:115c:a1e0:')
    )
  )
}

export type DefaultRouteInterfaceLookup = () => Promise<ReadonlySet<string> | null>

// 0.0.0.0 cannot accept IPv6; only an IPv6 bind can offer both families (#31161).
// `host` is a canonical IP literal.
function listenerServesFamily(host: string, family: 'IPv4' | 'IPv6'): boolean {
  const listenerFamily = isIP(host)
  if (listenerFamily === 6 && /^[0:]+$/.test(host)) {
    return true
  }
  // An IPv4-mapped bind (`::ffff:0.0.0.0`) accepts only IPv4.
  if (listenerFamily === 6 && host.startsWith('::ffff:')) {
    return family === 'IPv4'
  }
  return listenerFamily === (family === 'IPv6' ? 6 : 4)
}

function isProxyFakeIpIPv4Address(address: string): boolean {
  return /^198\.(?:18|19)\./.test(address)
}

/** `listenerHost` is the WS listener's network bind; only addresses it answers on are offered. */
export async function getPairingNetworkInterfaces(
  listenerHost: string,
  getDefaultRouteInterfaceNames: DefaultRouteInterfaceLookup = getWindowsDefaultRouteInterfaceNames
): Promise<NetworkInterface[]> {
  const pinned = pinnedListenerAddress(listenerHost)
  if (pinned === null) {
    return []
  }
  const pinnedCanonical = pinned === undefined ? undefined : canonicalIpLiteral(pinned)
  const listenerCanonical = canonicalIpLiteral(listenerHost)
  const result: NetworkInterface[] = []
  const interfaces = networkInterfaces()
  const usbTetherNames = await getLinuxUsbTetherInterfaceNames(Object.keys(interfaces))
  const hasHyperVInterface = Object.keys(interfaces).some((name) => /^vEthernet /i.test(name))

  for (const [name, addrs] of Object.entries(interfaces)) {
    const tailscaleAdapter = isTailscaleAdapter(name, addrs ?? [])
    for (const addr of addrs ?? []) {
      if (
        addr.internal ||
        (addr.family !== 'IPv4' && addr.family !== 'IPv6') ||
        (addr.family === 'IPv4' && isProxyFakeIpIPv4Address(addr.address)) ||
        // An APIPA/idle adapter's 169.254 or fe80 address is never dialable from the phone.
        isLinkLocalAddress(addr.address) ||
        (pinnedCanonical !== undefined && canonicalIpLiteral(addr.address) !== pinnedCanonical)
      ) {
        continue
      }
      if (!listenerServesFamily(listenerCanonical, addr.family)) {
        continue
      }
      const tailscale = tailscaleAdapter && isTailnetIPv4Address(addr.address)
      result.push({
        name,
        address: addr.address,
        ...(tailscale
          ? { tailscale: true }
          : isTunnelPairingInterface(name, addr.mac)
            ? { tunnel: true }
            : {})
      })
    }
  }
  // Ask only when the answer can change the ranking: vEthernet reachability, or a tie the bonus breaks.
  const defaultRouteInterfaceNames =
    hasHyperVInterface || hasRankTie(result, usbTetherNames)
      ? await getDefaultRouteInterfaceNames()
      : null
  const normalizedDefaultRouteInterfaceNames =
    defaultRouteInterfaceNames === null
      ? null
      : new Set([...defaultRouteInterfaceNames].map((name) => name.toLowerCase()))
  return result
    .map((iface) =>
      normalizedDefaultRouteInterfaceNames?.has(iface.name.toLowerCase())
        ? { ...iface, hasDefaultRoute: true }
        : iface
    )
    .sort((a, b) => rankInterface(a, usbTetherNames) - rankInterface(b, usbTetherNames))
}

/** The route bonus only decides anything when the best non-Tailscale candidates rank equal. */
function hasRankTie(
  interfaces: readonly NetworkInterface[],
  usbTetherNames: ReadonlySet<string>
): boolean {
  // A bridge is dropped before selection, so it can neither win the rank nor stand in for Tailscale.
  const advertisable = interfaces.filter(
    (iface) => !iface.tunnel && !isVirtualBridgeInterface(iface.name)
  )
  // A Tailscale address wins every tie at rank 0, so the bonus cannot change the advertised one.
  if (advertisable.some((iface) => iface.tailscale)) {
    return false
  }
  let best = Number.POSITIVE_INFINITY
  let bestCount = 0
  for (const iface of advertisable) {
    const rank = rankInterface(iface, usbTetherNames)
    if (rank < best) {
      best = rank
      bestCount = 1
    } else if (rank === best) {
      bestCount += 1
    }
  }
  return bestCount > 1
}

function rankInterface(iface: NetworkInterface, usbTetherNames: ReadonlySet<string>): number {
  const { name, address, hasDefaultRoute, tunnel } = iface
  if (iface.tailscale) {
    return 0
  }
  // Adapter class before family: real, then tunnels and USB tethers (one VPN or one phone can dial
  // them), then bridges (never auto-advertised).
  const classRank = isVirtualBridgeInterface(name, hasDefaultRoute)
    ? 4
    : tunnel || usbTetherNames.has(name)
      ? 2
      : 0
  // The default-route adapter is the one the LAN reaches; it wins ties within its class.
  const defaultRouteBonus = hasDefaultRoute ? 0.5 : 0
  return classRank + (address.includes(':') ? 2 : 1) - defaultRouteBonus
}

// Every spelling of an IPv6 literal (`::`, `0:0:0:0:0:0:0:1`, `::ffff:127.0.0.1`) compares alike.
function canonicalIpLiteral(address: string): string {
  const host = address.replace(/^\[|\]$/g, '')
  return isIP(host) === 6 ? new URL(`http://[${host}]`).hostname.slice(1, -1) : host
}

/** A pinned listener answers only on its own address, and on none a client can dial when it is loopback; undefined for a wildcard listener. */
export function pinnedListenerAddress(listenerHost: string): string | null | undefined {
  const host = listenerHost.replace(/^\[|\]$/g, '')
  const canonical = canonicalIpLiteral(host)
  if (isPairingWildcardHostname(canonical)) {
    return undefined
  }
  return classifyRemotePairingHostname(canonical) === 'loopback' ? null : host
}

export async function getDefaultPairingAddress(
  listenerHost: string,
  getDefaultRouteInterfaceNames: DefaultRouteInterfaceLookup = getWindowsDefaultRouteInterfaceNames
): Promise<string | null> {
  const pinned = pinnedListenerAddress(listenerHost)
  if (pinned !== undefined) {
    return pinned
  }
  return (
    selectAutoAdvertisedPairingAddress(
      await getPairingNetworkInterfaces(listenerHost, getDefaultRouteInterfaceNames)
    ) ?? null
  )
}
