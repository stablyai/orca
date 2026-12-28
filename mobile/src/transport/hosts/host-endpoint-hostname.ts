import { isValidNavigationHostname } from '../../../../src/shared/browser/navigation/scheme-less-host-port'
import type { Translate } from '../../i18n/mobile-i18n'
import { hostEndpointCopy } from './host-endpoint-copy'

const NUMERIC_IPV4_CANDIDATE = /^(?:0[xX][0-9a-fA-F]+|\d+)(?:\.(?:0[xX][0-9a-fA-F]+|\d+))*$/

export function validateHostname(host: string, t: Translate): string | null {
  if (!host) {
    return hostEndpointCopy.hostnameRequired(t)
  }
  if (/[^a-zA-Z0-9._:-]/.test(host)) {
    return hostEndpointCopy.invalidHostname(t)
  }
  const numericIpv4Error = validateNumericIpv4Candidate(host, t)
  if (numericIpv4Error) {
    return numericIpv4Error
  }
  const isIpv6 = host.includes(':')
  const valid = isIpv6
    ? /^[0-9a-fA-F:]+$/.test(host)
    : isValidNavigationHostname(host.toLowerCase())
  if (!valid) {
    return hostEndpointCopy.invalidHostname(t)
  }
  // The WebSocket URL parser also rejects malformed IPv6 and names ending in a numeric label.
  try {
    new URL(`ws://${isIpv6 ? `[${host}]` : host}`)
  } catch {
    return hostEndpointCopy.invalidHostname(t)
  }
  return null
}

export function validateNumericIpv4Candidate(host: string, t: Translate): string | null {
  if (!NUMERIC_IPV4_CANDIDATE.test(host)) {
    return null
  }
  if (!isCanonicalIpv4(host)) {
    return hostEndpointCopy.invalidHostname(t)
  }
  return null
}

export function isCanonicalIpv4(host: string): boolean {
  const octets = host.split('.')
  return (
    octets.length === 4 &&
    octets.every((octet) => /^(?:0|[1-9]\d{0,2})$/.test(octet) && Number(octet) <= 255)
  )
}
