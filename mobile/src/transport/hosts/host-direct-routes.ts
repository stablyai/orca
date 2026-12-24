import { normalizePairingUrl } from '../../../../src/shared/network/pairing-url'
import { classifyRemotePairingHostname } from '../../../../src/shared/remote-runtime/pairing/remote-pairing-address'
import { isTailscaleEndpoint } from '../../../../src/shared/remote-runtime/remote-runtime-tailscale-hint'
import type { HostProfile } from '../../host-catalog/host-profile'
import { isUnreachableFromPhone } from '../connection/undialable-direct-endpoint'

function directUrl(endpoint: string): URL | null {
  if (
    !/^wss?:\/\//i.test(endpoint) ||
    /[\s\\?#]/.test(endpoint) ||
    !normalizePairingUrl(endpoint) ||
    isUnreachableFromPhone(endpoint)
  ) {
    return null
  }
  return new URL(endpoint)
}

export function pairedRemotePath(
  host: Pick<HostProfile, 'endpoint' | 'directEndpointOrigin'>
): 'fallback' | 'tailscale' | null {
  if (host.directEndpointOrigin === 'manual') {
    return null
  }
  const url = directUrl(host.endpoint)
  if (!url) {
    return null
  }
  if (isTailscaleEndpoint(host.endpoint)) {
    return 'tailscale'
  }
  return url.protocol === 'wss:' && classifyRemotePairingHostname(url.hostname) === 'public'
    ? 'fallback'
    : null
}

export function pairingReachesOffLan(
  host: Pick<HostProfile, 'endpoint' | 'directEndpointOrigin' | 'relay'>,
  remotePath = pairedRemotePath(host)
): boolean {
  return host.relay !== undefined || remotePath !== null || isTailscaleEndpoint(host.endpoint)
}

export function isLocalNetworkEndpoint(endpoint: string): boolean {
  const url = directUrl(endpoint)
  return (
    url !== null &&
    url.pathname === '/' &&
    classifyRemotePairingHostname(url.hostname) === 'lan' &&
    !isTailscaleEndpoint(endpoint)
  )
}
