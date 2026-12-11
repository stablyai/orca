import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { normalizeNodeDistMirrorUrl } from '../../../shared/node-runtime/node-dist-mirror'
import {
  normalizeProxyBypassRules,
  normalizeProxyCaPath,
  normalizeProxyUrl
} from '../../../shared/network/network-proxy'

/** Network fields as they may be stored: an invalid URL or CA path is saved as empty, never as typed. */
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
  if ('httpProxyCaPath' in args) {
    const proxyCaPath = normalizeProxyCaPath(args.httpProxyCaPath)
    sanitized.httpProxyCaPath = proxyCaPath.ok ? proxyCaPath.value : ''
  }
  if ('nodeDistMirrorUrl' in args) {
    sanitized.nodeDistMirrorUrl = normalizeNodeDistMirrorUrl(args.nodeDistMirrorUrl).value
  }
}
