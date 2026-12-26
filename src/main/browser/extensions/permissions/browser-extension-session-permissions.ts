import { getBrowserExtensionProfileIdForSession } from '../api-runtime/browser-extension-api-host'
import { browserExtensionHostPatterns } from './browser-extension-permission-grants'
import {
  getBrowserExtensionProfileStateStore,
  type BrowserExtensionProfileState
} from '../profile-storage/browser-extension-profile-state-store'

const NO_GRANTS = { grantedPermissions: [], grantedOrigins: [] }

/** No grants while the saved ones can't be read. */
export function readBrowserExtensionProfileGrants(
  profileId: string,
  extensionId: string
): Pick<BrowserExtensionProfileState, 'grantedPermissions' | 'grantedOrigins'> {
  return getBrowserExtensionProfileStateStore().read(profileId, extensionId) ?? NO_GRANTS
}

/** Manifest host patterns plus origins the user granted in this session's profile. */
export function browserExtensionHostPatternsInSession(
  extension: Electron.Extension,
  session: Electron.Session
): string[] {
  const profileId = getBrowserExtensionProfileIdForSession(session)
  const grants = profileId ? readBrowserExtensionProfileGrants(profileId, extension.id) : NO_GRANTS
  return browserExtensionHostPatterns(extension.manifest, grants)
}
