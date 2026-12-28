import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'
import { scheduleIdleCheckForEmptyExtensionProfile } from './browser-extension-idle-tracking'
import { whenBrowserExtensionProfileUnloaded } from './browser-extension-session-loader'

/** Settings acts on a profile that may have no tab: start its extensions, and stop them again once idle. */
export async function startBrowserExtensionsForSettings(profileId: string): Promise<void> {
  const profile = browserSessionRegistry.getProfile(profileId)
  if (profile) {
    await browserSessionRegistry.ensureSessionInitialized?.(profile.partition)
  }
  await browserSessionRegistry.attachExtensions(profileId)
  await whenBrowserExtensionProfileUnloaded(profileId)
  scheduleIdleCheckForEmptyExtensionProfile(profileId)
}
