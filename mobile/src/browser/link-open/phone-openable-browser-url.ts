import { resolveRemoteFailureExternalUrl } from '../../../../src/shared/browser/navigation/browser-url'
import { isLoopbackEndpoint } from '../../../../src/shared/network/loopback-address'
import { isLoopbackHttpUrl } from '../../../../src/shared/workspace/ports/localhost-worktree-labels'
import { isBlankBrowserUrl } from '../pane-view/browser-url'
import { canOpenExternalLink } from '../../platform/external-links/external-link'

/** True when a URL points at a host-local loopback or wildcard bind address that the phone's own browser cannot reach. */
export function isHostLocalBrowserUrl(url: string): boolean {
  if (isLoopbackHttpUrl(url)) {
    return true
  }
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false
    }
    if (isLoopbackEndpoint(url)) {
      return true
    }
    const bare = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase()
    return bare === '0.0.0.0' || bare === '::'
  } catch {
    return false
  }
}

/** As desktop's streamed pane: only a public URL, since a local one names the host, not the phone. */
export function phoneOpenableBrowserUrl(url: string): string | null {
  if (isBlankBrowserUrl(url) || isHostLocalBrowserUrl(url)) {
    return null
  }
  const external = resolveRemoteFailureExternalUrl(url)
  return external && canOpenExternalLink(external) ? external : null
}
