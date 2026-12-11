import { browserSessionRegistry } from '../sessions/profiles/browser-session-registry'
import { getBrowserExtensionInstallStore } from './installation/browser-extension-install-store'

export function isBrowserExtensionEnabledInProfile(
  profileId: string,
  extensionId: string
): boolean {
  return (
    getBrowserExtensionInstallStore().get(extensionId) !== null &&
    browserSessionRegistry.getEnabledExtensionIds(profileId).includes(extensionId)
  )
}
