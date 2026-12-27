import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'
import {
  withExtensionEnabled,
  withoutExtension
} from '../profile-sessions/browser-extension-profile-enablement'
import { browserExtensionSourceProfileId } from '../profile-sessions/browser-extension-route-profiles'

/** Pinned extension ids for one browser profile, in pin order; saved with the profile's metadata. */
export function getPinnedBrowserExtensionIds(profileId: string): string[] {
  return browserSessionRegistry.getPinnedExtensionIds(profileId)
}

export function setBrowserExtensionPinned(
  profileId: string,
  extensionId: string,
  pinned: boolean
): void {
  // The per-profile id-set edits are the same ones the enabled lists use; SSH and This-device pages share their local profile's pins.
  browserSessionRegistry.updatePinnedExtensionIds((byProfile) =>
    withExtensionEnabled(byProfile, browserExtensionSourceProfileId(profileId), extensionId, pinned)
  )
}

/** Removing an extension unpins it everywhere. */
export function forgetPinnedBrowserExtension(extensionId: string): void {
  browserSessionRegistry.updatePinnedExtensionIds((byProfile) =>
    withoutExtension(byProfile, extensionId)
  )
}
