import type { BrowserClientProfileMetadata } from '../../../../shared/browser/client-hosting/browser-client-profile-switch-protocol'
import type { NetworkProxySettings } from '../../../../shared/network/network-proxy'
import {
  applyProxyCaTrustToSession,
  clearProxyCaTrustFromSession,
  type ApplyProxyCaTrustResult,
  type ProxyCaTrustSession
} from '../../../network/proxy-ca-trust'
const PROXY_PROBE_URL = 'http://browser-route-probe.invalid/'
const LOOPBACK_PROBE_URL = 'http://127.0.0.1/'

export type { BrowserClientHostViewer as BrowserRouteViewer } from '../../../../shared/browser/client-hosting/browser-client-host-placement'
import type { BrowserClientHostViewer as BrowserRouteViewer } from '../../../../shared/browser/client-hosting/browser-client-host-placement'

/**
 * The one choice of what a client-hosted page sends through its host. Your own computer: everything,
 * as before. A teammate: only loopback (the host's dev servers), the rest direct from this machine.
 * `*` bypasses everything, the later `<-loopback>` takes loopback and link-local back out of that
 * bypass, and the CIDRs return link-local to it, as in t3code's LoopbackTunnel.ts:586-599.
 */
export function browserRouteProxyBypassRules(viewer: BrowserRouteViewer): string {
  return viewer === 'teammate' ? '*,<-loopback>,169.254.0.0/16,fe80::/10' : '<-loopback>'
}

export type BrowserRouteElectronSession = {
  setProxy(config: {
    mode: 'fixed_servers'
    proxyRules: string
    proxyBypassRules: string
  }): Promise<void>
  closeAllConnections(): Promise<void>
  resolveProxy(url: string): Promise<string>
  setCertificateVerifyProc?: ProxyCaTrustSession['setCertificateVerifyProc']
}

export type BrowserRouteProxyEndpoint = Readonly<{ host: '127.0.0.1'; port: number }>

const appliedRouteSessionCaKeys = new WeakMap<BrowserRouteElectronSession, string | null>()

function routeSessionExpectedProxy(proxyEndpoint: BrowserRouteProxyEndpoint): string {
  return `SOCKS5 ${proxyEndpoint.host}:${proxyEndpoint.port}`
}

// Why: the CA guard probes every port the bypass rules name; a route session installs its own
// rules, so the global rules must not decide its probes or disable its trust.
function routeSessionCaSettings(
  settings: NetworkProxySettings | null | undefined,
  viewer: BrowserRouteViewer
): NetworkProxySettings | null | undefined {
  return settings && { ...settings, httpProxyBypassRules: browserRouteProxyBypassRules(viewer) }
}

export function clearBrowserRouteSessionProxyCaTrust(session: BrowserRouteElectronSession): void {
  appliedRouteSessionCaKeys.delete(session)
  clearProxyCaTrustFromSession(session)
}

export async function reapplyBrowserRouteSessionProxyCaTrust(
  session: BrowserRouteElectronSession,
  proxyEndpoint: BrowserRouteProxyEndpoint,
  viewer: BrowserRouteViewer,
  settings: NetworkProxySettings | null | undefined
): Promise<void> {
  const result = await applyProxyCaTrustToSession(
    session,
    routeSessionCaSettings(settings, viewer),
    {
      proxyActive: true,
      expectedProxy: routeSessionExpectedProxy(proxyEndpoint)
    }
  )
  if (result.superseded) {
    return
  }
  const previousKey = appliedRouteSessionCaKeys.get(session)
  appliedRouteSessionCaKeys.set(session, result.appliedCaKey)
  if (previousKey !== result.appliedCaKey) {
    try {
      await session.closeAllConnections()
    } catch (error) {
      // Why: an unknown key makes the next reapply close again, so old-verdict sockets cannot survive.
      appliedRouteSessionCaKeys.delete(session)
      throw error
    }
  }
}

export async function reapplyBrowserRouteSessionsProxyCaTrust(
  sessions: Iterable<
    Readonly<{
      session: BrowserRouteElectronSession
      proxyEndpoint: BrowserRouteProxyEndpoint
      viewer: BrowserRouteViewer
    }>
  >,
  settings: NetworkProxySettings | null | undefined
): Promise<void> {
  await Promise.allSettled(
    [...sessions].map((entry) =>
      reapplyBrowserRouteSessionProxyCaTrust(
        entry.session,
        entry.proxyEndpoint,
        entry.viewer,
        settings
      )
    )
  )
}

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
  readProxySettings?: () => NetworkProxySettings | null
}

export async function prepareBrowserRouteSessionPolicy(input: {
  profileMetadata?: BrowserClientProfileMetadata
  partition: string
  browserProfileId: string
  proxyEndpoint: BrowserRouteProxyEndpoint
  /** Absent: one of this user's own computers. */
  viewer?: BrowserRouteViewer
  dependencies: BrowserRouteSessionPolicyDependencies
}): Promise<BrowserRouteElectronSession> {
  const session = input.dependencies.getSession(input.partition)
  const viewer = input.viewer ?? 'own-computer'
  let proxySetup: Promise<void> | null = null
  try {
    proxySetup = session.setProxy({
      mode: 'fixed_servers',
      proxyRules: `socks5://${input.proxyEndpoint.host}:${input.proxyEndpoint.port}`,
      proxyBypassRules: browserRouteProxyBypassRules(viewer)
    })
    await input.dependencies.setupPolicies({
      ...(input.profileMetadata ? { profileMetadata: input.profileMetadata } : {}),
      partition: input.partition,
      browserProfileId: input.browserProfileId,
      session,
      viewer
    })
    await proxySetup
    await session.closeAllConnections()
    const socks = routeSessionExpectedProxy(input.proxyEndpoint)
    const [loopback, other] = await Promise.all([
      session.resolveProxy(LOOPBACK_PROBE_URL),
      session.resolveProxy(PROXY_PROBE_URL)
    ])
    if (loopback.trim() !== socks || other.trim() !== (viewer === 'teammate' ? 'DIRECT' : socks)) {
      throw new Error('browser_route_partition_proxy_verification_failed')
    }
    const readCaPath = () => input.dependencies.readProxySettings?.()?.httpProxyCaPath ?? ''
    let caPath: string
    let caResult: ApplyProxyCaTrustResult
    // Why: settings changes reapply only admitted partitions, so redo the apply if the CA changed mid-load.
    do {
      const settings = input.dependencies.readProxySettings?.()
      caPath = settings?.httpProxyCaPath ?? ''
      caResult = await applyProxyCaTrustToSession(
        session,
        routeSessionCaSettings(settings, viewer),
        {
          proxyActive: true,
          expectedProxy: socks
        }
      )
    } while (readCaPath() !== caPath)
    if (!caResult.superseded) {
      appliedRouteSessionCaKeys.set(session, caResult.appliedCaKey)
    }
  } catch (error) {
    await proxySetup?.catch(() => {})
    clearBrowserRouteSessionProxyCaTrust(session)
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

export function assertBrowserRouteProxyEndpoint(
  endpoint: Readonly<{ host: string; port: number }>
): asserts endpoint is BrowserRouteProxyEndpoint {
  if (
    endpoint.host !== '127.0.0.1' ||
    !Number.isInteger(endpoint.port) ||
    endpoint.port < 1 ||
    endpoint.port > 65_535
  ) {
    throw new Error('browser_route_partition_proxy_invalid')
  }
}

export function sameBrowserRouteProxyEndpoint(
  left: BrowserRouteProxyEndpoint,
  right: BrowserRouteProxyEndpoint
): boolean {
  return left.host === right.host && left.port === right.port
}
