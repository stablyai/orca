import { nativeTheme, type WebContents } from 'electron'
import { BROWSER_GUEST_NATIVE_THEME_UPDATED } from '../../../shared/browser/guest-lifecycle/browser-guest-native-theme'

const guests = new Set<WebContents>()

function notifyGuests(): void {
  for (const guest of guests) {
    if (!guest.isDestroyed() && !guest.isCrashed()) {
      guest.send(BROWSER_GUEST_NATIVE_THEME_UPDATED)
    }
  }
}

export function trackBrowserGuestNativeTheme(guest: WebContents): void {
  if (guests.has(guest)) {
    return
  }
  if (guests.size === 0) {
    nativeTheme.on('updated', notifyGuests)
  }
  guests.add(guest)
  guest.once('destroyed', () => {
    guests.delete(guest)
    if (guests.size === 0) {
      nativeTheme.removeListener('updated', notifyGuests)
    }
  })
}
