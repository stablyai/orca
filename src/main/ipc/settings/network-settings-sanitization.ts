import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { normalizeNodeDistMirrorUrl } from '../../../shared/node-runtime/node-dist-mirror'
import { normalizeProxyBypassRules, normalizeProxyUrl } from '../../../shared/network/network-proxy'

const MAX_DIRECT_SERVERS = 1024

function isServerId(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0 && id.length <= 256
}

export function updatedDirectServerIds(
  current: GlobalSettings['pairedRuntimeDirectServerIds'],
  args: { environmentId: string; direct: boolean }
): string[] {
  if (!isServerId(args?.environmentId) || typeof args.direct !== 'boolean') {
    throw new Error('Invalid server proxy preference')
  }
  const ids = new Set(Array.isArray(current) ? current.filter(isServerId) : [])
  if (args.direct) {
    ids.add(args.environmentId)
  } else {
    ids.delete(args.environmentId)
  }
  if (ids.size > MAX_DIRECT_SERVERS) {
    throw new Error('Too many direct servers')
  }
  return [...ids]
}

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
      ? [...new Set(args.pairedRuntimeDirectServerIds.filter(isServerId))].slice(
          0,
          MAX_DIRECT_SERVERS
        )
      : []
  }
  if ('nodeDistMirrorUrl' in args) {
    sanitized.nodeDistMirrorUrl = normalizeNodeDistMirrorUrl(args.nodeDistMirrorUrl).value
  }
}
