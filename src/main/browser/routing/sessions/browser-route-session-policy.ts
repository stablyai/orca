import { BROWSER_PROXY_HOST } from '../../network/tunnels/browser-proxy-host'
import type { BrowserClientProfileMetadata } from '#shared/browser/client-hosting/browser-client-profile-switch-protocol'
const PROXY_PROBE_URL = 'http://browser-route-probe.invalid/'
const LOOPBACK_PROBE_URL = 'http://127.0.0.1/'

export type { BrowserClientHostViewer as BrowserRouteViewer } from '#shared/browser/client-hosting/browser-client-host-placement'
import type { BrowserClientHostViewer as BrowserRouteViewer } from '#shared/browser/client-hosting/browser-client-host-placement'

/**
 * The one choice of what a client-hosted page sends through its host. Your own computer: everything,
 * as before. A teammate: only loopback (the host's dev servers), the rest direct from this machine.
 * `*` bypasses everything, the later `<-loopback>` takes loopback and link-local back out of that
 * bypass, and the CIDRs return link-local to it, as in t3code's LoopbackTunnel.ts:586-599.
 */
function browserRouteProxyBypassRules(viewer: BrowserRouteViewer): string {
  return viewer === 'teammate' ? '*,<-loopback>,169.254.0.0/16,fe80::/10' : '<-loopback>'
}

export type BrowserRouteElectronSession = {
  setCertificateVerifyProc?: Electron.Session['setCertificateVerifyProc']
  setProxy(config: {
    mode: 'fixed_servers'
    proxyRules: string
    proxyBypassRules: string
  }): Promise<void>
  closeAllConnections(): Promise<void>
  resolveProxy(url: string): Promise<string>
}

export type BrowserRouteProxyEndpoint = Readonly<{
  host: '127.0.0.1'
  port: number
  certificate?: string
}>

export type BrowserRouteProxy = { current: BrowserRouteProxyEndpoint }

type BrowserRouteSessionPolicyDependencies = {
  getSession(partition: string): BrowserRouteElectronSession
  setupPolicies(input: {
    profileMetadata?: BrowserClientProfileMetadata
    partition: string
    browserProfileId: string
    session: BrowserRouteElectronSession
    viewer: BrowserRouteViewer
  }): void | Promise<void>
  clearPolicies(input: { partition: string; session: BrowserRouteElectronSession }): void
}

export async function prepareBrowserRouteSessionPolicy(input: {
  profileMetadata?: BrowserClientProfileMetadata
  partition: string
  browserProfileId: string
  proxyEndpoint: BrowserRouteProxyEndpoint
  /** Absent: one of this user's own computers. */
  viewer?: BrowserRouteViewer
  isCurrent?: () => boolean
  dependencies: BrowserRouteSessionPolicyDependencies
}): Promise<BrowserRouteElectronSession> {
  const session = input.dependencies.getSession(input.partition)
  const viewer = input.viewer ?? 'own-computer'
  let proxySetup: Promise<void> | null = null
  try {
    proxySetup = setBrowserRouteProxy(session, input.proxyEndpoint, viewer)
    await input.dependencies.setupPolicies({
      ...(input.profileMetadata ? { profileMetadata: input.profileMetadata } : {}),
      partition: input.partition,
      browserProfileId: input.browserProfileId,
      session,
      viewer
    })
    await proxySetup
    await session.closeAllConnections()
    await verifyBrowserRouteProxy(session, input.proxyEndpoint, viewer, input.isCurrent)
  } catch (error) {
    await proxySetup?.catch(() => {})
    try {
      await session.closeAllConnections()
    } catch {
      // The partition remains outside admission even when connection cleanup fails.
    }
    try {
      input.dependencies.clearPolicies({ partition: input.partition, session })
    } catch {
      // The partition remains outside the allowlist even if policy cleanup fails.
    }
    throw error
  }
  return session
}

export async function verifyBrowserRouteProxy(
  session: BrowserRouteElectronSession,
  endpoint: BrowserRouteProxyEndpoint,
  viewer: BrowserRouteViewer,
  isCurrent?: () => boolean
): Promise<void> {
  try {
    const expected = endpoint.certificate
      ? `HTTPS ${BROWSER_PROXY_HOST}:${endpoint.port}`
      : `SOCKS5 ${endpoint.host}:${endpoint.port}`
    const [loopback, other] = await Promise.all([
      session.resolveProxy(LOOPBACK_PROBE_URL),
      session.resolveProxy(PROXY_PROBE_URL)
    ])
    if (
      loopback.trim() !== expected ||
      other.trim() !== (viewer === 'teammate' ? 'DIRECT' : expected)
    ) {
      throw new Error('browser_route_partition_proxy_verification_failed')
    }
  } catch (error) {
    if (!isCurrent || isCurrent()) {
      throw error
    }
  }
}

export function assertBrowserRouteProxyEndpoint(
  endpoint: Readonly<{ host: string; port: number; certificate?: string }>
): asserts endpoint is BrowserRouteProxyEndpoint {
  if (
    endpoint.host !== '127.0.0.1' ||
    !Number.isInteger(endpoint.port) ||
    endpoint.port < 1 ||
    endpoint.port > 65_535 ||
    (endpoint.certificate !== undefined &&
      !/^sha256\/[A-Za-z0-9+/]{43}=$/.test(endpoint.certificate))
  ) {
    throw new Error('browser_route_partition_proxy_invalid')
  }
}

export function sameBrowserRouteProxyEndpoint(
  left: BrowserRouteProxyEndpoint,
  right: BrowserRouteProxyEndpoint
): boolean {
  return (
    left.host === right.host && left.port === right.port && left.certificate === right.certificate
  )
}

const pins = new WeakMap<BrowserRouteElectronSession, string>()

export function setBrowserRouteProxy(
  session: BrowserRouteElectronSession,
  endpoint: BrowserRouteProxyEndpoint,
  viewer: BrowserRouteViewer
): Promise<void> {
  assertBrowserRouteProxyEndpoint(endpoint)
  if (endpoint.certificate) {
    if (!session.setCertificateVerifyProc) {
      throw new Error('browser_route_proxy_verification_unavailable')
    }
    pins.set(session, endpoint.certificate)
    session.setCertificateVerifyProc(({ hostname, certificate }, decide) => {
      decide(verifyBrowserProxyCertificate(hostname, certificate.fingerprint, pins.get(session)))
    })
  } else if (pins.delete(session)) {
    session.setCertificateVerifyProc?.(null)
  }
  return session.setProxy({
    mode: 'fixed_servers',
    proxyRules: endpoint.certificate
      ? `https://${BROWSER_PROXY_HOST}:${endpoint.port}`
      : `socks5://${endpoint.host}:${endpoint.port}`,
    proxyBypassRules: browserRouteProxyBypassRules(viewer)
  })
}

export function verifyBrowserProxyCertificate(
  hostname: string,
  fingerprint: string,
  pin: string | undefined
): number {
  if (hostname !== BROWSER_PROXY_HOST) {
    return -3
  }
  return pin && fingerprint === pin ? 0 : -2
}
