import { isTailscaleEndpoint } from '../../../src/shared/remote-runtime/remote-runtime-tailscale-hint'
import { translate } from '../i18n/mobile-i18n'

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

// Unreachable 100.x/*.ts.net usually means a wedged Tailscale tunnel on iOS; suggest toggling the VPN.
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
