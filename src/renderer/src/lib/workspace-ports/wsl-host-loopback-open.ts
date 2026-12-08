import { openSystemHttpLink } from '@/lib/browser/navigation/http-link-routing'
import { serverIsWslHost } from './server-port-forward-support'

/**
 * Opens a WSL host's localhost URL as is when this computer's loopback already reaches that port,
 * as mirrored networking does; a forward would only take the next port. Returns whether it opened.
 */
export async function openWslHostLoopbackDirectly(
  rawUrl: string,
  environmentId: string,
  port: number
): Promise<boolean> {
  const answers = window.api.runtimeEnvironments.portForwards?.wslHostPortAnswersOnLoopback
  if (!answers || !serverIsWslHost(environmentId)) {
    return false
  }
  // A failed check falls back to a forward, which still reaches the port.
  if (!(await answers({ environmentId, port }).catch(() => false))) {
    return false
  }
  const url = new URL(rawUrl)
  // A wildcard bind is reached on 127.0.0.1; browsers don't dial 0.0.0.0 or [::] on Windows.
  if (url.hostname === '0.0.0.0' || url.hostname === '[::]') {
    url.hostname = '127.0.0.1'
  }
  await openSystemHttpLink(url.toString())
  return true
}
