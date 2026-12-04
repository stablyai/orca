import { resolveBrowserRouteGuestPopupOpener } from '../../routing/guest-authority/browser-route-guest-popup-ownership'
import {
  clearExpectedBrowserPageDrives,
  expectBrowserPageDrive,
  takeExpectedBrowserPageDrive,
  type BrowserGuestDrive
} from './browser-page-drive-expectations'

export { expectBrowserPageDrive, type BrowserGuestDrive }

// Never reused, so a launch that outlives its page's attachment can tell it was retired.
let lastAttachment = 0
const attachmentByGuestId = new Map<number, number>()

// Keyed by WebContents id, never reused while Orca runs: detaching or re-registering a page's
// policies keeps the mark; only its destruction or the desktop user's own input clears it.
const driveByGuestId = new Map<number, BrowserGuestDrive>()
const watchedForDestruction = new WeakSet<Electron.WebContents>()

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
}

export function retireAllBrowserGuestAttachments(): void {
  attachmentByGuestId.clear()
  clearExpectedBrowserPageDrives()
}

// Route popups run no guest policies, so they share their opener's mark.
function driveOwner(guestWebContentsId: number): number {
  return resolveBrowserRouteGuestPopupOpener(guestWebContentsId) ?? guestWebContentsId
}

function markDriveById(guestWebContentsId: number, drive: BrowserGuestDrive): void {
  const owner = driveOwner(guestWebContentsId)
  const current = driveByGuestId.get(owner)
  driveByGuestId.set(owner, {
    agentOpened: drive.agentOpened || current?.agentOpened === true,
    cdpProxy: drive.cdpProxy || current?.cdpProxy === true
  })
}

function markDrive(contents: Electron.WebContents, drive: BrowserGuestDrive): void {
  // A late message on a closed page marks nothing.
  if (contents.isDestroyed()) {
    return
  }
  markDriveById(contents.id, drive)
  if (!watchedForDestruction.has(contents)) {
    watchedForDestruction.add(contents)
    const id = contents.id
    contents.once('destroyed', () => driveByGuestId.delete(id))
  }
}

/**
 * Any client of a page's CDP proxy socket may be an agent, including one acting outside a queued
 * command, so nothing the page starts afterwards counts as the desktop user's.
 */
export function noteCdpProxyPageCommand(contents: Electron.WebContents): void {
  markDrive(contents, { agentOpened: false, cdpProxy: true })
}

/** Only the desktop user's own input clears it: a paired viewer's relayed input travels the proxy too. */
export function releaseBrowserGuestDrive(contents: Electron.WebContents): void {
  driveByGuestId.delete(driveOwner(contents.id))
}

export function browserGuestDrive(contents: Electron.WebContents): BrowserGuestDrive | null {
  return driveByGuestId.get(driveOwner(contents.id)) ?? null
}

/** A popup window starts with its opener's mark. */
export function inheritBrowserGuestDrive(openerId: number, popupId: number): void {
  const drive = driveByGuestId.get(driveOwner(openerId))
  if (drive) {
    markDriveById(popupId, drive)
  }
}

/** The mark a tab opened by `opener` starts with; null when the desktop user's page opened it. */
export function newTabDrive(
  opener: Electron.WebContents,
  agentLeading: boolean
): BrowserGuestDrive | null {
  const inherited = browserGuestDrive(opener)
  const drive = {
    agentOpened: agentLeading || inherited?.agentOpened === true,
    cdpProxy: inherited?.cdpProxy === true
  }
  return drive.agentOpened || drive.cdpProxy ? drive : null
}

/** Called as a page's guest registers, before it can ask for anything as a tab. */
export function adoptBrowserPageDrive(browserPageId: string, guest: Electron.WebContents): void {
  const drive = takeExpectedBrowserPageDrive(browserPageId)
  if (drive) {
    markDrive(guest, drive)
  }
}

/**
 * A tab the renderer could not name in advance reports the page it became; marks it now if its
 * guest already registered.
 */
export function moveExpectedBrowserPageDrive(
  expectedPageId: string,
  browserPageId: string,
  registeredGuest: Electron.WebContents | null
): void {
  if (expectedPageId === browserPageId) {
    return
  }
  const drive = takeExpectedBrowserPageDrive(expectedPageId)
  if (!drive) {
    return
  }
  if (registeredGuest) {
    markDrive(registeredGuest, drive)
  } else {
    expectBrowserPageDrive(drive, browserPageId)
  }
}
