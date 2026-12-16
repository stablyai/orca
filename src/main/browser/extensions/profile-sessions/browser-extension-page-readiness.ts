import { session } from 'electron'
import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'
import { isBrowserRoutePartition } from '../../routing/partitions/browser-route-identity'
import { whenBrowserRoutePartitionCookiesReady } from '../../cookies/session-restore/browser-session-cookie-route-restore'
import { isLocalSshBrowserPartition } from '../../routing/local-host-partitions/local-ssh-browser-partitions'
import { browserRouteSessionRegistry } from '../../routing/sessions/browser-route-session-runtime'
import { linkBrowserExtensionsToRouteSession } from './browser-extension-route-sessions'
import { whenBrowserExtensionsStartFor } from './browser-extension-page-start'
import { getAttachedBrowserExtensionProfileId } from './browser-extension-session-loader'
import { isBrowserExtensionSupportEnabled } from '../browser-extension-support'

/**
 * Starts the extensions a page in this partition runs and resolves once a page there may be
 * created, as a browser restores tabs only after the profile's extensions load: a request in flight
 * when a webRequest extension loads is dropped by Electron, so the page must not exist before then.
 * Resolves at once when nothing is starting.
 */
export async function whenBrowserPartitionReadyForPage(
  partition: string,
  options?: { skipSessionInit?: boolean }
): Promise<void> {
  if (!options?.skipSessionInit) {
    await (isBrowserRoutePartition(partition)
      ? whenBrowserRoutePartitionCookiesReady(partition)
      : browserSessionRegistry.ensureSessionInitialized?.(partition))
  }
  if (!isBrowserExtensionSupportEnabled()) {
    return
  }
  // Attached already (every page but a profile's first): no lookup over every saved profile.
  const attached = getAttachedBrowserExtensionProfileId(partition)
  if (attached) {
    await whenBrowserExtensionsStartFor(attached)
    return
  }
  const profileId =
    browserSessionRegistry.profileIdForPartition(partition) ??
    (browserRouteSessionRegistry.isAllowedPartition(partition) ||
    isLocalSshBrowserPartition(partition)
      ? linkBrowserExtensionsToRouteSession(session.fromPartition(partition))
      : null)
  if (!profileId) {
    return
  }
  await browserSessionRegistry.attachExtensions(profileId)
  await whenBrowserExtensionsStartFor(profileId)
}
