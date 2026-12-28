import { openSystemHttpLink } from '@/lib/browser/navigation/http-link-routing'
import type { ShellOpenUrlOptions } from '../../../../shared/shell/opening/shell-open-types'
import { serverIsWslHost } from './server-port-forward-support'

/** Opens a mirrored WSL host's localhost URL as is, where a forward would take the next port; true when opened. */
export async function openWslHostLoopbackDirectly(
  rawUrl: string,
  environmentId: string,
  options?: ShellOpenUrlOptions
): Promise<boolean> {
  const url = new URL(rawUrl)
  const sharesLoopback = window.api.runtimeEnvironments.portForwards?.wslHostSharesLoopback
  // Mirrored mode isn't documented to share ::1, so an IPv6 loopback literal keeps its forward.
  if (!sharesLoopback || !serverIsWslHost(environmentId) || url.hostname === '[::1]') {
    return false
  }
  // A failed check keeps the forward, which reaches the distro in any networking mode.
  if (!(await sharesLoopback({ environmentId }).catch(() => false))) {
    return false
  }
  // A wildcard bind opens as localhost, so the browser tries both address families as for a local server.
  if (url.hostname === '0.0.0.0' || url.hostname === '[::]') {
    url.hostname = 'localhost'
  }
  await openSystemHttpLink(url.toString(), options)
  return true
}
