import { resolveBrowserRouteGuestPopupOpener } from '../../routing/guest-authority/browser-route-guest-popup-ownership'

// Never reused, so a launch that outlives its page's attachment can tell it was retired.
let lastAttachment = 0
const attachmentByGuestId = new Map<number, number>()
// Guests a raw CDP proxy client reached since the desktop user last gave them input.
const cdpProxyDrivenGuestIds = new Set<number>()

/** A guest's policies attached; a second attach of the same guest keeps its attachment. */
export function beginBrowserGuestAttachment(guestWebContentsId: number): void {
  if (!attachmentByGuestId.has(guestWebContentsId)) {
    attachmentByGuestId.set(guestWebContentsId, ++lastAttachment)
  }
}

/** The guest's current attachment; undefined once retired or never attached. */
export function browserGuestAttachment(guestWebContentsId: number): number | undefined {
  return attachmentByGuestId.get(guestWebContentsId)
}

export function retireBrowserGuestAttachment(guestWebContentsId: number): void {
  attachmentByGuestId.delete(guestWebContentsId)
  cdpProxyDrivenGuestIds.delete(guestWebContentsId)
}

export function retireAllBrowserGuestAttachments(): void {
  attachmentByGuestId.clear()
  cdpProxyDrivenGuestIds.clear()
}

/**
 * Any client of a page's CDP proxy socket may be an agent, including one acting outside a queued
 * command, so nothing the page starts afterwards counts as the desktop user's.
 */
export function noteCdpProxyPageCommand(guestWebContentsId: number): void {
  cdpProxyDrivenGuestIds.add(guestWebContentsId)
}

/** Only the desktop user's own input clears it: a paired viewer's relayed input travels the proxy too. */
export function releaseCdpProxyDrive(guestWebContentsId: number): void {
  cdpProxyDrivenGuestIds.delete(guestWebContentsId)
}

export function isCdpProxyDrivenGuest(guestWebContentsId: number): boolean {
  // Route popups run no guest policies, so they follow their opener.
  return cdpProxyDrivenGuestIds.has(
    resolveBrowserRouteGuestPopupOpener(guestWebContentsId) ?? guestWebContentsId
  )
}
