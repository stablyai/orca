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
// Set by the desktop: Electron is not imported here, since the runtime also loads this module.
let contentsById: (webContentsId: number) => Electron.WebContents | null = () => null

export function resolveBrowserGuestDriveContentsWith(
  lookup: (webContentsId: number) => Electron.WebContents | null
): void {
  contentsById = lookup
}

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

/** Stores the mark on the page that owns it, cleared when that page, not a popup of it, is destroyed. */
function markOwner(owner: Electron.WebContents, drive: BrowserGuestDrive): void {
  // A late message on a closed page marks nothing.
  if (owner.isDestroyed()) {
    return
  }
  const id = owner.id
  const current = driveByGuestId.get(id)
  driveByGuestId.set(id, {
    agentOpened: drive.agentOpened || current?.agentOpened === true,
    cdpProxy: drive.cdpProxy || current?.cdpProxy === true
  })
  if (!watchedForDestruction.has(owner)) {
    watchedForDestruction.add(owner)
    owner.once('destroyed', () => driveByGuestId.delete(id))
  }
}

function markDrive(contents: Electron.WebContents, drive: BrowserGuestDrive): void {
  if (contents.isDestroyed()) {
    return
  }
  const ownerId = driveOwner(contents.id)
  // An opener already gone has no page left to mark.
  const owner = ownerId === contents.id ? contents : contentsById(ownerId)
  if (owner) {
    markOwner(owner, drive)
  }
}

/**
 * A page a paired server placed here, or just navigated or automated: that server's agents drive
 * it out of this desktop's sight, so it is marked before it can load anything.
 */
export function noteRemotelyDrivenBrowserPage(
  contents: Electron.WebContents | number | undefined
): void {
  const page = typeof contents === 'number' ? contentsById(contents) : contents
  if (page) {
    markDrive(page, { agentOpened: true, cdpProxy: false })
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
export function inheritBrowserGuestDrive(
  opener: Electron.WebContents,
  popup: Electron.WebContents
): void {
  const drive = opener.isDestroyed() ? undefined : driveByGuestId.get(driveOwner(opener.id))
  if (drive) {
    markDrive(popup, drive)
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
