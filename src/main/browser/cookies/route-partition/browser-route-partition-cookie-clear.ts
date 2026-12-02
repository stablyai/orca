import { restoreBrowserRoutePartitionSessionCookies } from '../session-restore/browser-session-cookie-route-restore'
import { boundLocalSshBrowserPartition } from '../../routing/local-host-partitions/local-ssh-browser-partition-bindings'
import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'
import {
  forgetClientRouteCookieImportSource,
  sshCookieImportRoute
} from '../client-route/client-route-cookie-import-source-store'

/** Clears a route jar (SSH or This-device pages) durably after `clearSource` re-checked it and forgot its badge;
 *  false when `clearSource` refused, throws when the clear didn't stick. */
export async function clearRoutePartitionCookies(
  partition: string,
  clearSource: () => boolean | Promise<boolean> = () => true
): Promise<boolean> {
  const { clearRouteCookieJarWithSource } = await import(
    '../session-restore/browser-session-cookie-clear'
  )
  const cleared = await clearRouteCookieJarWithSource(partition, async () => {
    if (!(await clearSource())) {
      return false
    }
    // Forget first, like the badge, so quitting mid-clear can't leave a Refresh behind.
    const { forgetCookieImportRecord } = await import('../refresh/browser-cookie-import-record')
    await forgetCookieImportRecord(partition)
    // A route jar restores its saved session cookies lazily; a later restore would undo this clear.
    await restoreBrowserRoutePartitionSessionCookies(partition)
    return true
  })
  void import('../sign-in-import/browser-sign-in-import-memory')
    .then(({ forgetSignInImportPartition }) => forgetSignInImportPartition(partition, false))
    .catch(() => {})
  return cleared
}

/** Clears the jar this SSH host's pages of one local profile use, on this computer. */
export async function clearSshRouteProfileCookies(
  targetId: string,
  profileId: string
): Promise<boolean> {
  if (!browserSessionRegistry.getProfile(profileId)) {
    return false
  }
  // Read before the badge goes, so a binding conflict fails with the badge still telling the truth.
  const partition = boundLocalSshBrowserPartition(targetId, profileId)
  const forgetSource = () =>
    forgetClientRouteCookieImportSource({ route: sshCookieImportRoute(targetId), profileId })
  // No page or import has bound this host's jar for the profile: it holds nothing.
  if (partition === null) {
    await forgetSource()
    return true
  }
  return clearRoutePartitionCookies(partition, async () => {
    if (boundLocalSshBrowserPartition(targetId, profileId) !== partition) {
      return false
    }
    await forgetSource()
    return true
  })
}
