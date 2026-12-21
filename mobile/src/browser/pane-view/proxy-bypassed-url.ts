import {
  isHttpDefaultLocalIpv6,
  isPrivateIpv4
} from '../../../../src/shared/browser/navigation/http-default-local-host'
import { isLoopbackAddress } from '../../../../src/shared/network/loopback-address'

/**
 * Whether WebKit sends this http(s) URL past a web view's proxy: loopback, wildcard and private-network
 * addresses (RFC 1918, CGNAT, link-local, IPv6 ULA). The drawn tab cannot reach them through the host, and on the
 * phone they name the phone or its own LAN, so these pages stream from the host. Names other than localhost go to
 * the proxy, so a .local name still draws. ProxiedBrowserLocalDestination.swift applies the same rule natively.
 */
export function isProxyBypassedBrowserUrl(rawUrl: string): boolean {
  let url: URL
  try {
    url = new URL(rawUrl.trim())
  } catch {
    return false
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return false
  }
  const host = url.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
  return (
    host !== '' && (isLoopbackAddress(host) || isPrivateIpv4(host) || isHttpDefaultLocalIpv6(host))
  )
}
