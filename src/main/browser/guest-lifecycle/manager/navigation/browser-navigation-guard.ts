import { isSameExtensionNavigation } from '../../../../../shared/browser/extensions/browser-extension-url'
import { normalizeBrowserNavigationUrl } from '../../../../../shared/browser/navigation/browser-url'
import { getLastDesktopUserInputStartedAt } from '../../input/browser-guest-input-gesture'
import { initiatingFrameUrl } from '../../prompts/browser-external-app-launch'
import type { BrowserPageControl } from '../control/browser-page-control'
import type { BrowserGuestPopups } from '../popups/browser-guest-popups'
import { isStartedByTopDocument } from './browser-main-frame-navigation'

type BrowserNavigationGuardHost = Pick<BrowserPageControl, 'isAgentLeadingGuest'> &
  Pick<BrowserGuestPopups, 'requestExternalAppLaunch'> & {
    /** A popup no person has used yet may not open an app unasked. */
    popupNeedsActivation: () => boolean
  }

type NavigationEvent = Electron.Event<{ initiator?: Electron.WebFrameMain | null }>

/** Refuses a guest's navigation to a URL the browser may not show; true lets it continue. */
export function createBrowserNavigationGuard(
  guest: Electron.WebContents,
  host: BrowserNavigationGuardHost
): (event: NavigationEvent, url: string, isMainFrame: boolean) => boolean {
  return (
    event: Electron.Event<{ initiator?: Electron.WebFrameMain | null }>,
    url: string,
    isMainFrame: boolean
  ): boolean => {
    // Challenge resources use HTTP(S) blobs; opaque blobs remain blocked.
    if (url.startsWith('blob:https://') || url.startsWith('blob:http://')) {
      return true
    }
    // Initial file previews are allowed; web navigations and redirects must not reach local files.
    if (url.startsWith('file:')) {
      event.preventDefault()
      return false
    }
    // Why: an extension page (admitted at attach) may move between its own pages, nowhere else.
    if (url.startsWith('chrome-extension:') && isSameExtensionNavigation(guest.getURL(), url)) {
      return true
    }
    if (!normalizeBrowserNavigationUrl(url)) {
      // Initial-src validation does not cover later navigations.
      event.preventDefault()
      host.requestExternalAppLaunch(guest, url, () => initiatingFrameUrl(event.initiator), {
        // A request with no observable initiator cannot borrow the tab's site.
        pageInitiated: Boolean(event.initiator),
        // Only the top document navigating itself speaks for the tab's site (window.open and
        // frame requests cannot prove that), and an agent's navigation must not open apps unasked.
        unattended:
          isMainFrame &&
          isStartedByTopDocument(guest, event.initiator) &&
          !host.isAgentLeadingGuest(guest.id) &&
          (!host.popupNeedsActivation() || getLastDesktopUserInputStartedAt(guest) !== null)
      })
      return false
    }
    return true
  }
}
