import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { normalizeNodeDistMirrorUrl } from '../../../shared/node-runtime/node-dist-mirror'
import { normalizeProxyBypassRules, normalizeProxyUrl } from '../../../shared/network/network-proxy'

/** Network fields as they may be stored: an invalid URL is saved as empty, never as typed. */
export function sanitizeNetworkSettings(
  args: Partial<GlobalSettings>,
  sanitized: Partial<GlobalSettings>
): void {
  if ('httpProxyUrl' in args) {
    const proxyUrl = normalizeProxyUrl(args.httpProxyUrl)
    sanitized.httpProxyUrl = proxyUrl.ok ? proxyUrl.value : ''
  }
  if ('httpProxyBypassRules' in args) {
    sanitized.httpProxyBypassRules = normalizeProxyBypassRules(args.httpProxyBypassRules)
  }
  if ('pairedRuntimeDirectServerIds' in args) {
    sanitized.pairedRuntimeDirectServerIds = Array.isArray(args.pairedRuntimeDirectServerIds)
      ? [
          ...new Set(
            args.pairedRuntimeDirectServerIds.filter(
              (id) => typeof id === 'string' && id.length > 0 && id.length <= 256
            )
          )
        ].slice(0, 1024)
      : []
  }
  if ('nodeDistMirrorUrl' in args) {
    sanitized.nodeDistMirrorUrl = normalizeNodeDistMirrorUrl(args.nodeDistMirrorUrl).value
  }
}
