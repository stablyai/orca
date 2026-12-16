export { forgetBrowserPasswordVault } from '../../../browser-passwords/browser-password-vaults'
import { forgetBrowserSiteDisplay } from '../../site-settings/display/browser-site-display-store'
import { forgetBrowserSitePermissions } from '../../site-settings/permissions/browser-site-permission-store'
import { forgetBrowserSessionCookies } from '../../cookies/session-restore/browser-session-cookie-route-restore'
import { forgetBrowserSignInImportMemory } from '../../cookies/sign-in-import/browser-sign-in-import-memory'

export function forgetBrowserProfileOwnedStores(profileId: string): void {
  forgetBrowserSitePermissions(profileId)
  forgetBrowserSiteDisplay(profileId)
  forgetBrowserSessionCookies(profileId)
  forgetBrowserSignInImportMemory(profileId)
}
