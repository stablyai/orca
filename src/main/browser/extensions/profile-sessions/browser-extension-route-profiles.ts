import type { InstalledBrowserExtension } from '../../../../shared/browser/extensions/browser-extension-types'
import {
  browserExtensionRouteProfileId,
  browserExtensionRouteSessionProfile,
  browserExtensionSourceProfileId,
  deleteBrowserExtensionRouteProfile,
  linkBrowserExtensionRouteProfile,
  listBrowserExtensionRouteProfileIds,
  routeExtensionProfileIdsOf
} from './browser-extension-route-profile-map'
import {
  getBrowserExtensionSessionForProfile,
  loadBrowserExtensionIntoProfile,
  unloadBrowserExtensionFromProfile,
  unloadBrowserExtensionsFromIdleProfile,
  whenBrowserExtensionProfileUnloaded
} from './browser-extension-session-loader'
import { forgetBrowserExtensionProfileData } from '../profile-storage/browser-extension-profile-data-forget'

export {
  browserExtensionRouteProfileId,
  browserExtensionRouteSessionProfile,
  browserExtensionSourceProfileId,
  linkBrowserExtensionRouteProfile,
  listBrowserExtensionRouteProfileIds
}

/**
 * Before a remote page's storage is wiped: stop its extensions and forget the state Orca keeps for
 * them outside the partition, also when they didn't run this launch. Never opens the session.
 */
export async function retireBrowserExtensionRouteProfile(partition: string): Promise<void> {
  const profileId = browserExtensionRouteProfileId(partition)
  deleteBrowserExtensionRouteProfile(profileId)
  // Why not detach: the whole partition folder goes, so Chromium's storage needs no retiring.
  await unloadBrowserExtensionsFromIdleProfile(profileId, () => {})
  // An idle unload already under way returned above at once.
  await whenBrowserExtensionProfileUnloaded(profileId)
  await forgetBrowserExtensionProfileData(profileId)
}

/**
 * Turning one on in a profile also starts it wherever that profile runs and doesn't have it yet:
 * the profile itself, and its SSH and This-device pages. Idle ones load it when they reopen.
 */
export async function loadBrowserExtensionWhereProfileRuns(
  sourceProfileId: string,
  extension: InstalledBrowserExtension
): Promise<void> {
  const profileIds = [sourceProfileId, ...routeExtensionProfileIdsOf(sourceProfileId)].filter(
    (profileId) => {
      const sess = getBrowserExtensionSessionForProfile(profileId)
      return sess !== null && !sess.extensions.getExtension(extension.id)
    }
  )
  await Promise.all(
    profileIds.map((profileId) =>
      loadBrowserExtensionIntoProfile(profileId, extension).catch((error: unknown) => {
        // Why not thrown: the caller's own load succeeded; another page's instance must not undo it.
        console.warn(`[browser-extensions] Could not start ${extension.id} in ${profileId}:`, error)
      })
    )
  )
}

export function unloadBrowserExtensionFromRouteProfilesOf(
  sourceProfileId: string,
  extensionId: string
): void {
  for (const profileId of routeExtensionProfileIdsOf(sourceProfileId)) {
    unloadBrowserExtensionFromProfile(profileId, extensionId)
  }
}
