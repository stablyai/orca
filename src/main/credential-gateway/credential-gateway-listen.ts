import { isIP } from 'node:net'

const WILDCARD_HOSTS = new Set(['0.0.0.0', '::', ''])

export function parseCredentialGatewayListen(
  value: string | undefined
): { host: string; port: number } | null {
  const match = value?.trim().match(/^(\[[0-9a-fA-F:]+\]|[0-9a-zA-Z.-]+):(\d{1,5})$/)
  const port = match ? Number(match[2]) : Number.NaN
  const host = match ? match[1].replace(/^\[|\]$/g, '') : ''
  if (!match || WILDCARD_HOSTS.has(host) || !Number.isInteger(port) || port < 1 || port > 65_535) {
    return null
  }
  return { host, port }
}

/** `ORCA_CREDENTIAL_GATEWAY_LISTEN` as a comma-separated list (tailnet and LAN); null if any is invalid. */
export function parseCredentialGatewayListenList(
  value: string | undefined
): { host: string; port: number }[] | null {
  const entries = (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
  const parsed = entries.map((entry) => parseCredentialGatewayListen(entry))
  return parsed.length > 0 && parsed.every((entry) => entry !== null)
    ? parsed.filter((entry): entry is { host: string; port: number } => entry !== null)
    : null
}

/**
 * Whether a request's source address names its host on this listen address: loopback (this
 * computer) or the tailnet (100.64.0.0/10, fd7a:115c:a1e0::/48), where WireGuard vouches for it.
 * Anywhere else (a LAN, a pod network, behind a router's SNAT) only a client certificate does.
 */
export function sourceIdentifiesHost(host: string): boolean {
  if (host === 'localhost' || host === '::1' || host.startsWith('127.')) {
    return true
  }
  if (isIP(host) === 4) {
    const [first, second] = host.split('.').map(Number)
    return first === 100 && second >= 64 && second <= 127
  }
  return isIP(host) === 6 && /^fd7a:115c:a1e0:/i.test(host)
}
