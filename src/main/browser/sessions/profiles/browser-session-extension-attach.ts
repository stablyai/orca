import type { BrowserSessionProfileMap } from './browser-session-profile-map'
import type { BrowserSessionLazyInitializer } from './browser-session-lazy-init'
import type { BrowserSessionProfile } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { getBrowserExtensionSessionForProfile } from '../../extensions/profile-sessions/browser-extension-session-loader'
import { browserExtensionRouteSessionProfile as routeSessionProfile } from '../../extensions/profile-sessions/browser-extension-route-profiles'
import { isBrowserExtensionSupportEnabled } from '../../extensions/browser-extension-support'
import { trackAttachedBrowserExtensionSessionIdle } from '../../extensions/profile-sessions/browser-extension-idle-tracking'

export async function attachProfileExtensions(
  profileId: string,
  context: {
    profiles: BrowserSessionProfileMap
    lazyInit: BrowserSessionLazyInitializer
    attach: (profile: BrowserSessionProfile) => Electron.Session | null
  }
): Promise<boolean> {
  const localProfile = context.profiles.get(profileId)
  const profile = localProfile ?? routeSessionProfile(profileId)
  if (!profile || !isBrowserExtensionSupportEnabled()) {
    return false
  }
  if (getBrowserExtensionSessionForProfile(profileId)) {
    return true
  }
  try {
    const wait = context.lazyInit.pendingExtensionAttachWait(profile.partition, !!localProfile)
    if (wait) {
      await wait
      const current = context.profiles.get(profileId) ?? routeSessionProfile(profileId)
      if (current?.partition !== profile.partition || !isBrowserExtensionSupportEnabled()) {
        return false
      }
      if (getBrowserExtensionSessionForProfile(profileId)) {
        return true
      }
    }
    const sess = context.attach(profile)
    if (!sess) {
      return false
    }
    trackAttachedBrowserExtensionSessionIdle(profileId, sess, () =>
      attachProfileExtensions(profileId, context)
    )
    return true
  } catch (error) {
    console.warn('[browser-session] Extension attach failed:', error)
    return false
  }
}
