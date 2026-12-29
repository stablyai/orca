import type {
  PortForwardEntry,
  EnrichedDetectedPort
} from '../../../../shared/remote-runtime/ssh/ssh-types'
import type { WorkspacePort } from '../../../../shared/workspace/ports/workspace-ports'
import { portForwardKey } from '@/lib/workspace-ports/port-forward-remote-host'

const HTTPS_PORTS = new Set([443, 8443])
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0', '::'])

// Normalize numeric bind addresses to URLs browsers can reliably open.
function hostForLocalAction(host: string): string {
  if (!host) {
    return 'localhost'
  }
  if (host.startsWith('[') && host.endsWith(']')) {
    return host
  }
  return host.includes(':') ? `[${host}]` : host
}

function defaultPortForProtocol(protocol: string): string | null {
  if (protocol === 'http:' || protocol === 'ws:') {
    return '80'
  }
  if (protocol === 'https:' || protocol === 'wss:') {
    return '443'
  }
  return null
}

export function addressForPort(port: WorkspacePort): string {
  // Prefer terminal-advertised origins over kernel binds; users expect custom hostnames in copied URLs.
  if (port.kind === 'workspace' && port.advertisedUrl) {
    try {
      const url = new URL(port.advertisedUrl)
      return url.host || `${hostForLocalAction(port.connectHost)}:${port.port}`
    } catch {
      // Fall through to OS-derived address.
    }
  }
  return `${hostForLocalAction(port.connectHost)}:${port.port}`
}

// Keep explicit port (including default 80/443) for Copy Address without changing displayed addresses.
export function copyAddressForPort(port: WorkspacePort): string {
  if (port.kind === 'workspace' && port.advertisedUrl) {
    try {
      const url = new URL(port.advertisedUrl)
      if (url.hostname) {
        const resolvedPort = url.port || defaultPortForProtocol(url.protocol) || String(port.port)
        return `${hostForLocalAction(url.hostname)}:${resolvedPort}`
      }
    } catch {
      // Fall through to OS-derived address.
    }
  }
  return `${hostForLocalAction(port.connectHost)}:${port.port}`
}

export function browserUrlForPort(port: WorkspacePort): string {
  if (port.kind === 'workspace' && port.advertisedUrl) {
    return port.advertisedUrl
  }
  const protocol = port.protocol === 'https' ? 'https' : 'http'
  return `${protocol}://${hostForLocalAction(port.connectHost)}:${port.port}`
}

/** Reuse advertised DNS names with local SSH-forward ports; reject remote loopback/IP literals and fall back to 127.0.0.1. Trust user host mappings without DNS probing. */
function customHostFromAdvertised(advertisedUrl: string | undefined): string | null {
  if (!advertisedUrl) {
    return null
  }
  try {
    const url = new URL(advertisedUrl)
    const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
    if (LOOPBACK_HOSTS.has(hostname)) {
      return null
    }
    // IPv4 or IPv6 literals are not portable to the local box.
    if (/^[0-9.]+$/.test(hostname) || hostname.includes(':')) {
      return null
    }
    return url.hostname
  } catch {
    return null
  }
}

type AdvertisedPortUrlFields = {
  advertisedProtocol?: 'http' | 'https'
  advertisedUrl?: string
  remotePort: number
}

function advertisedProtocolForPort(port: AdvertisedPortUrlFields): 'http' | 'https' {
  if (port.advertisedProtocol) {
    return port.advertisedProtocol
  }
  if (port.advertisedUrl) {
    try {
      const protocol = new URL(port.advertisedUrl).protocol.replace(/:$/, '')
      if (protocol === 'http' || protocol === 'https') {
        return protocol
      }
    } catch {
      // Fall through to the same port heuristic used for entries without an advertised URL.
    }
  }
  return HTTPS_PORTS.has(port.remotePort) ? 'https' : 'http'
}

// A paired forward carries no scheme. Match its server listener before guessing from the port.
function pairedForwardProtocol(
  entry: PortForwardEntry,
  ports?: readonly WorkspacePort[]
): 'http' | 'https' | undefined {
  if (!ports || entry.advertisedProtocol || entry.advertisedUrl) {
    return undefined
  }
  const { remoteHost, remotePort } = entry
  let scheme: 'http' | 'https' | undefined
  for (const { port, connectHost, protocol } of ports) {
    if (port !== remotePort || !LOOPBACK_HOSTS.has(connectHost)) {
      continue
    }
    if (remoteHost !== 'localhost' && connectHost !== 'localhost' && remoteHost !== connectHost) {
      continue
    }
    // IPv4 and IPv6 can serve different applications on the same port.
    if ((protocol !== 'http' && protocol !== 'https') || (scheme && scheme !== protocol)) {
      return undefined
    }
    scheme = protocol
  }
  return scheme
}

export function browserUrlForPortForwardEntry(
  entry: PortForwardEntry,
  pairedPorts?: readonly WorkspacePort[]
): string {
  const protocol = pairedForwardProtocol(entry, pairedPorts) ?? advertisedProtocolForPort(entry)
  const host = customHostFromAdvertised(entry.advertisedUrl) ?? '127.0.0.1'
  return `${protocol}://${host}:${entry.localPort}`
}

/** Case-insensitive, unbracketed and without a root dot (localhost. names localhost too). */
function loopbackMatchName(host: string): string {
  return host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
}

// Browsers resolve *.localhost to loopback themselves.
function forwardMatchKey(host: string, port: number): string {
  const hostname = loopbackMatchName(host)
  return portForwardKey(hostname.endsWith('.localhost') ? 'localhost' : hostname, port)
}

/** The address of an SSH host's loopback URL through the forward of its port; null when that port is not forwarded. */
export function forwardedUrlForRemoteUrl(
  rawUrl: string,
  forwards: readonly PortForwardEntry[]
): string | null {
  return forwardedTargetForRemoteUrl(rawUrl, forwards)?.url ?? null
}

/** The forward of a remote loopback URL's port and the local URL through it. */
export function forwardedTargetForRemoteUrl(
  rawUrl: string,
  forwards: readonly PortForwardEntry[]
): { url: string; forward: PortForwardEntry } | null {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return null
  }
  const port = Number(url.port) || (url.protocol === 'https:' ? 443 : 80)
  const key = forwardMatchKey(url.hostname, port)
  const forward = forwards.find(
    (entry) => forwardMatchKey(entry.remoteHost, entry.remotePort) === key
  )
  if (!forward) {
    return null
  }
  const hostname = loopbackMatchName(url.hostname)
  // Keep the page's own localhost name for its Host header, cookies and redirect URIs; opening it
  // through its forward names 127.0.0.1 instead when another local app holds [::1] on the port.
  if (hostname !== 'localhost' && !hostname.endsWith('.localhost') && hostname !== '127.0.0.1') {
    url.hostname = '127.0.0.1'
  }
  url.port = String(forward.localPort)
  return { url: url.toString(), forward }
}

export function addressForPortForwardEntry(entry: PortForwardEntry): string {
  const { hostname } = new URL(browserUrlForPortForwardEntry(entry))
  return `${hostname}:${entry.localPort}`
}

export function advertisedBrowserUrlForForwardedRow(entry: PortForwardEntry): string | null {
  if (!customHostFromAdvertised(entry.advertisedUrl)) {
    return null
  }
  return browserUrlForPortForwardEntry(entry)
}

export function advertisedBrowserUrlForDetectedPort(port: EnrichedDetectedPort): string | null {
  const host = customHostFromAdvertised(port.advertisedUrl)
  if (!host) {
    return null
  }
  const protocol = advertisedProtocolForPort({
    advertisedProtocol: port.advertisedProtocol,
    advertisedUrl: port.advertisedUrl,
    remotePort: port.port
  })
  return `${protocol}://${host}:${port.port}`
}
