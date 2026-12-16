import { withTimeout } from '../../cdp/commands/cdp-command-timeout'
import type { BrowserClientProfileMetadata } from '../../../../shared/browser/client-hosting/browser-client-profile-switch-protocol'
const POLICY_ADMISSION_MS = 5_000
const POLICY_CLEANUP_MS = 1_000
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
}

export type BrowserRouteProxyEndpoint = Readonly<{ host: '127.0.0.1'; port: number }>

export type BrowserRouteSessionPolicyDependencies = {
  getSession(partition: string): BrowserRouteElectronSession
  setupPolicies(input: {
    profileMetadata?: BrowserClientProfileMetadata
    partition: string
    browserProfileId: string
    session: BrowserRouteElectronSession
    viewer: BrowserRouteViewer
    assertCurrent: () => void
  }): void | Promise<void>
  clearPolicies(input: { partition: string; session: BrowserRouteElectronSession }): void
}

type PolicyState = {
  tail: Promise<void>
  pending: number
  installed: boolean
}

const policies = new Map<string, PolicyState>()

export function releaseBrowserRouteSessionPolicyOwnership(partition: string): void {
  policies.delete(partition)
}

export async function prepareBrowserRouteSessionPolicy(input: {
  profileMetadata?: BrowserClientProfileMetadata
  partition: string
  browserProfileId: string
  proxyEndpoint: BrowserRouteProxyEndpoint
  /** Absent: one of this user's own computers. */
  viewer?: BrowserRouteViewer
  isCancelled?: () => boolean
  dependencies: BrowserRouteSessionPolicyDependencies
}): Promise<BrowserRouteElectronSession> {
  const session = input.dependencies.getSession(input.partition)
  const viewer = input.viewer ?? 'own-computer'
  let state = policies.get(input.partition)
  if (!state) {
    state = { tail: Promise.resolve(), pending: 0, installed: false }
    policies.set(input.partition, state)
  }
  state.pending += 1
  const previous = state.tail
  const done = Promise.withResolvers<void>()
  // An expired waiter must never let a later caller bypass the active attempt.
  state.tail = previous.then(() => done.promise)
  const owns = (): boolean => policies.get(input.partition) === state
  let revoked = false
  const assertCurrent = (): void => {
    if (revoked || !owns() || input.isCancelled?.()) {
      throw new Error('browser_route_partition_retired')
    }
  }
  const admit = async (): Promise<void> => {
    assertCurrent()
    await session.setProxy({
      mode: 'fixed_servers',
      proxyRules: `socks5://${input.proxyEndpoint.host}:${input.proxyEndpoint.port}`,
      proxyBypassRules: browserRouteProxyBypassRules(viewer)
    })
    assertCurrent()
    await input.dependencies.setupPolicies({
      ...(input.profileMetadata ? { profileMetadata: input.profileMetadata } : {}),
      partition: input.partition,
      browserProfileId: input.browserProfileId,
      session,
      viewer,
      assertCurrent
    })
    assertCurrent()
    await session.closeAllConnections()
    assertCurrent()
    const socks = `SOCKS5 ${input.proxyEndpoint.host}:${input.proxyEndpoint.port}`
    const [loopback, other] = await Promise.all([
      session.resolveProxy(LOOPBACK_PROBE_URL),
      session.resolveProxy(PROXY_PROBE_URL)
    ])
    if (loopback.trim() !== socks || other.trim() !== (viewer === 'teammate' ? 'DIRECT' : socks)) {
      throw new Error('browser_route_partition_proxy_verification_failed')
    }
  }
  try {
    await withTimeout(
      previous,
      POLICY_ADMISSION_MS + POLICY_CLEANUP_MS,
      'browser_session_proxy_timeout'
    )
    await withTimeout(admit(), POLICY_ADMISSION_MS, 'browser_session_proxy_timeout')
    assertCurrent()
    state.installed = true
    return session
  } finally {
    revoked = true
    if (owns() && !state.installed && state.pending === 1) {
      try {
        await withTimeout(
          session.closeAllConnections(),
          POLICY_CLEANUP_MS,
          'browser_session_proxy_timeout'
        )
      } catch {
        // A failed connection cleanup still leaves the partition outside admission.
      }
      if (owns() && state.pending === 1) {
        policies.delete(input.partition)
        try {
          input.dependencies.clearPolicies({ partition: input.partition, session })
        } catch {
          // Failed attempts never enter the allowlist.
        }
      }
    }
    state.pending -= 1
    done.resolve()
  }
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
