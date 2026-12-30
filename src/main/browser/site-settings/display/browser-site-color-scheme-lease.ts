import { browserPageEmulation } from '../../cdp/commands/browser-page-emulation'
import type { BrowserSiteColorScheme } from '#shared/browser/site-settings/browser-site-display'

export type GuestColorSchemeLease = {
  guestId: number
}

export function applyGuestColorScheme(args: {
  guest: Electron.WebContents
  colorScheme: BrowserSiteColorScheme | undefined
  current: GuestColorSchemeLease | null
  setLease: (next: GuestColorSchemeLease | null) => void
}): void {
  const { guest, colorScheme, current, setLease } = args
  if (!colorScheme && !current) {
    return
  }
  browserPageEmulation.applySiteColorScheme(guest, colorScheme)
  setLease(colorScheme ? { guestId: guest.id } : null)
}

export function releaseGuestColorSchemeLease(state: GuestColorSchemeLease | null): void {
  if (!state) {
    return
  }
  browserPageEmulation.onGuestRetired(state.guestId)
}
