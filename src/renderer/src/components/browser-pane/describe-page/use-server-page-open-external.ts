import { useRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/use-runtime-environment-capability'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { openServerLoopbackInSystemBrowser } from '@/lib/workspace-ports/server-port-forward-open'
import { workspaceRunsOnServer } from '@/lib/workspace-ports/server-port-forward-support'
import { NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/workspace-ports-runtime-capabilities'
import {
  normalizeExternalBrowserUrl,
  redactKagiSessionToken
} from '../../../../../shared/browser/navigation/browser-url'
import { isLoopbackBrowserUrl } from '../../../../../shared/browser/navigation/loopback-browser-url'
import { getRemoteRoutedOpenableExternalUrl } from './browser-page-url-display'

/** Resolves ⋯ › Open in default browser for any URL on a paired server's page; null when nothing can open. */
export function useServerPageOpenExternalResolver(
  environmentId: string,
  worktreeId: string
): (pageUrl: string) => (() => void) | null {
  // Web clients have no loopback of their own to forward to.
  const serverForwards = useRuntimeEnvironmentCapability(
    window.api.runtimeEnvironments.portForwards ? environmentId : null,
    NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY
  )
  return (pageUrl: string): (() => void) | null => {
    const url = normalizeExternalBrowserUrl(redactKagiSessionToken(pageUrl))
    if (url && isLoopbackBrowserUrl(url)) {
      // The page browses from its workspace's host; only the server's own localhost can be forwarded.
      return serverForwards && workspaceRunsOnServer(environmentId, worktreeId)
        ? () => void openServerLoopbackInSystemBrowser(url, environmentId, worktreeId)
        : null
    }
    const publicUrl = getRemoteRoutedOpenableExternalUrl(pageUrl)
    return publicUrl
      ? () => void openAppHttpLink(publicUrl, { worktreeId, destination: 'system' })
      : null
  }
}

/** ⋯ › Open in default browser for a paired server's page: its localhost opens through a forward of that port; null when nothing can open. */
export function useServerPageOpenExternal(
  pageUrl: string,
  environmentId: string,
  worktreeId: string
): (() => void) | null {
  return useServerPageOpenExternalResolver(environmentId, worktreeId)(pageUrl)
}
