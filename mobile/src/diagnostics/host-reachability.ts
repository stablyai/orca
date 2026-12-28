import { isTailscaleEndpoint } from '../../../src/shared/remote-runtime/remote-runtime-tailscale-hint'
import { translate } from '../i18n/mobile-i18n'
import {
  directSocketUrl,
  readSystemRoutes,
  TailscaleRouteError,
  watchDirectRoute
} from '../tailscale/tailscale'

const HOST_REACHABILITY_TIMEOUT_MS = 4000
type Reachability =
  | 'reachable'
  | 'unreachable'
  | 'routes-unavailable'
  | 'node-unavailable'
  | 'route-changed'

// Probe reachability without completing the encrypted runtime handshake.
export function testHostReachability(
  endpoint: string,
  publicKeyB64: string
): Promise<Reachability> {
  return new Promise((resolve) => {
    let ws: WebSocket
    try {
      ws = new WebSocket(directSocketUrl(endpoint, publicKeyB64))
    } catch (error) {
      if (error instanceof TailscaleRouteError) {
        resolve(readSystemRoutes() ? 'node-unavailable' : 'routes-unavailable')
      } else {
        resolve('unreachable')
      }
      return
    }

    let settled = false
    const finish = (result: Reachability): void => {
      if (settled) {
        return
      }
      settled = true
      unwatch?.()
      clearTimeout(timeout)
      try {
        ws.close()
      } catch {
        // A close failure cannot change the result.
      }
      resolve(result)
    }

    const unwatch = watchDirectRoute(endpoint, publicKeyB64, () => finish('route-changed'))
    const timeout = setTimeout(() => finish('unreachable'), HOST_REACHABILITY_TIMEOUT_MS)
    ws.onopen = () => finish('reachable')
    ws.onerror = () => finish('unreachable')
    ws.onclose = () => finish('unreachable')
  })
}

export function formatEndpoint(endpoint: string): string {
  try {
    const url = new URL(endpoint)
    return url.host
  } catch {
    return 'invalid endpoint'
  }
}

function formatHostDisplay(endpoint: string): string {
  try {
    const url = new URL(endpoint)
    return url.host
  } catch {
    return translate('diagnostics.hostReachability.invalidEndpoint', 'invalid endpoint')
  }
}

export function unreachableHostDetail(
  endpoint: string,
  reason: Exclude<Reachability, 'reachable'>
): string {
  if (reason === 'routes-unavailable') {
    return translate(
      'diagnostics.hostReachability.routesUnavailable',
      'Couldn’t read network choices. Tap Retry in Settings → Tailscale.'
    )
  }
  if (reason === 'node-unavailable') {
    return translate(
      'diagnostics.hostReachability.nodeUnavailable',
      'Built-in Tailscale is unavailable. Check Settings → Tailscale.'
    )
  }
  if (reason === 'route-changed') {
    return translate(
      'diagnostics.hostReachability.routeChanged',
      'Network changed during the check. Run it again.'
    )
  }
  const host = formatHostDisplay(endpoint)
  if (isTailscaleEndpoint(endpoint)) {
    return translate(
      'diagnostics.hostReachability.cannotReachTailscale',
      'Cannot reach {{host}} — check Tailscale',
      { host }
    )
  }
  return translate('diagnostics.hostReachability.cannotReach', 'Cannot reach {{host}}', { host })
}
