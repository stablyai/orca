import { clientTabFavicon } from '#shared/browser/browser-favicon-url'
import { isBrowserClientPageGuest } from '../../../client-pages/lifecycle/browser-client-page-memory-registry'
import { notifyBrowserGuestMetadataObservers } from '../../navigation/browser-guest-metadata'

/** Keeps the icon a guest's page declares; true when one arrives where there was none. */
export function noteGuestFavicons(
  iconByGuestId: Map<number, string | null>,
  guest: Pick<Electron.WebContents, 'id' | 'getURL'>,
  browserPageId: string | undefined,
  favicons: readonly string[]
): boolean {
  const icon = clientTabFavicon(favicons, guest.getURL())
  if (icon && 'url' in icon) {
    return setGuestFavicon(iconByGuestId, guest.id, browserPageId, icon.url) === 'arrived'
  }
  // A hosted page's pane reads this one inside the guest; the icon before it stays until then.
  if (!icon || !browserPageId || !isBrowserClientPageGuest(browserPageId, guest.id)) {
    setGuestFavicon(iconByGuestId, guest.id, browserPageId, null)
  }
  return false
}

/** Null for a swap, which rides the page's next publish: animated icons change many times a second. */
export function setGuestFavicon(
  iconByGuestId: Map<number, string | null>,
  guestId: number,
  browserPageId: string | undefined,
  icon: string | null
): 'arrived' | 'cleared' | null {
  const before = iconByGuestId.get(guestId)
  iconByGuestId.set(guestId, icon)
  if (before !== undefined && Boolean(icon) === Boolean(before)) {
    return null
  }
  if (browserPageId) {
    notifyBrowserGuestMetadataObservers(browserPageId)
  }
  return icon ? 'arrived' : 'cleared'
}
