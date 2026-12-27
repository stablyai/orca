import { isTailscaleEndpoint } from '../../../src/shared/remote-runtime/remote-runtime-tailscale-hint'
import { translate } from '../i18n/mobile-i18n'
import { directSocketUrl } from '../tailscale/tailscale'

const HOST_REACHABILITY_TIMEOUT_MS = 4000

// Probe reachability without completing the encrypted runtime handshake.
export async function testHostReachability(
  endpoint: string,
  publicKeyB64?: string
): Promise<boolean> {
  return new Promise((resolve) => {
    let ws: WebSocket
    try {
      ws = new WebSocket(directSocketUrl(endpoint, publicKeyB64))
    } catch {
      resolve(false)
      return
    }

    let settled = false
    let timeout: ReturnType<typeof setTimeout> | null = null

    const finish = (reachable: boolean, closeSocket: boolean): void => {
      if (settled) {
        return
      }
      settled = true
      if (timeout) {
        clearTimeout(timeout)
        timeout = null
      }
      if (closeSocket) {
        try {
          ws.close()
        } catch {
          // The probe is already complete; close failures should not change the diagnostic result.
        }
      }
      resolve(reachable)
    }

    timeout = setTimeout(() => {
      finish(false, true)
    }, HOST_REACHABILITY_TIMEOUT_MS)

    ws.onopen = () => {
      finish(true, true)
    }

    ws.onerror = () => {
      finish(false, true)
    }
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

export function unreachableHostDetail(endpoint: string): string {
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
