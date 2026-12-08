import { openSystemHttpLink } from '@/lib/browser/navigation/http-link-routing'
import { serverIsWslHost } from './server-port-forward-support'

/** Opens a mirrored WSL host's localhost URL as is, where a forward would take the next port; true when opened. */
export async function openWslHostLoopbackDirectly(
  rawUrl: string,
  environmentId: string
): Promise<boolean> {
  const sharesLoopback = window.api.runtimeEnvironments.portForwards?.wslHostSharesLoopback
  if (!sharesLoopback || !serverIsWslHost(environmentId)) {
    return false
  }
  // A failed check keeps the forward, which reaches the distro in any networking mode.
  if (!(await sharesLoopback({ environmentId }).catch(() => false))) {
    return false
  }
  const url = new URL(rawUrl)
  // A wildcard bind opens as localhost, so the browser tries both address families as for a local server.
  if (url.hostname === '0.0.0.0' || url.hostname === '[::]') {
    url.hostname = 'localhost'
  }
  await openSystemHttpLink(url.toString())
  return true
}
