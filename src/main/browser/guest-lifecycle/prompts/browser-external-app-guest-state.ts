import { getActiveRpcCaller } from '../../../runtime/rpc/callers/active-call'
import type { RpcCallerIdentity } from '../../../runtime/rpc/callers/rpc-caller-identity'
import { resolveBrowserRouteGuestPopupOpener } from '../../routing/guest-authority/browser-route-guest-popup-ownership'
import {
  clearBrowserPageDrives,
  expectBrowserPageDrive,
  noteBrowserPageDrive,
  releaseBrowserPageDrive,
  takeBrowserPageDrive,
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
let pageIdOf: (webContentsId: number) => string | null = () => null

export function resolveBrowserGuestDriveContentsWith(
  lookup: (webContentsId: number) => Electron.WebContents | null,
  /** The page a registered guest shows, whose later guests inherit its mark. */
  pageLookup: (webContentsId: number) => string | null = () => null
): void {
  contentsById = lookup
  pageIdOf = pageLookup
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
  clearBrowserPageDrives()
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
  const marked = {
    agentOpened: drive.agentOpened || current?.agentOpened === true,
    cdpProxy: drive.cdpProxy || current?.cdpProxy === true
  }
  driveByGuestId.set(id, marked)
  const pageId = pageIdOf(id)
  if (pageId) {
    noteBrowserPageDrive(pageId, marked)
  }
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

/**
 * A paired device's command, from its person as much as its agent: navigation and input it sends
 * reach the page around the CDP proxy, yet come from outside this desktop just the same.
 */
export function notePairedDevicePageCommand(
  caller: RpcCallerIdentity | undefined,
  contents: Electron.WebContents | null
): void {
  if (caller?.kind === 'paired-device' && contents) {
    markDrive(contents, { agentOpened: false, cdpProxy: true })
  }
}

/**
 * Who sent what is about to reach a page: a CDP proxy client, or the RPC caller of the command.
 * Captured when the command arrives, since a socket callback or a later task runs outside its call.
 */
export type ExternalDriveProvenance = 'cdp-proxy' | RpcCallerIdentity | undefined

/** The provenance of the RPC call running now; a CDP proxy client passes its own instead. */
export function captureExternalDriveProvenance(): ExternalDriveProvenance {
  return getActiveRpcCaller()
}

/** Whether acts this sender makes mark the page: a CDP proxy client's or a paired device's. */
export function isExternalDriveProvenance(provenance: ExternalDriveProvenance): boolean {
  return provenance === 'cdp-proxy' || provenance?.kind === 'paired-device'
}

/** A page whose next guest an external sender's act loads: that guest registers marked. */
export function noteExternalBrowserPageDrive(
  browserPageId: string,
  provenance: ExternalDriveProvenance
): void {
  if (isExternalDriveProvenance(provenance)) {
    noteBrowserPageDrive(browserPageId, { agentOpened: false, cdpProxy: true })
  }
}

/**
 * Marks the page an act is about to reach when a CDP proxy client or a paired device sent it; the
 * desktop's own and local RPC callers leave it as it is. Call it with no await before the act:
 * desktop input in between would clear the mark first.
 */
export function noteExternalPageDelivery(
  contents: Electron.WebContents | null,
  provenance: ExternalDriveProvenance
): void {
  if (provenance === 'cdp-proxy') {
    if (contents) {
      noteCdpProxyPageCommand(contents)
    }
    return
  }
  notePairedDevicePageCommand(provenance, contents)
}

/** As noteExternalPageDelivery, for an act made inside the RPC call that asked for it. */
export function notePairedDeviceActingOn(contents: Electron.WebContents | null): void {
  noteExternalPageDelivery(contents, captureExternalDriveProvenance())
}

/** Only the desktop user's own input clears it: a paired viewer's relayed input travels the proxy too. */
export function releaseBrowserGuestDrive(contents: Electron.WebContents): void {
  const owner = driveOwner(contents.id)
  driveByGuestId.delete(owner)
  const pageId = pageIdOf(owner)
  if (pageId) {
    releaseBrowserPageDrive(pageId)
  }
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

/**
 * Called as a guest registers for a page, before it becomes the page's tab: it starts with the mark
 * the page was opened with or its last guest held, and the page keeps any mark this guest had.
 */
export function adoptBrowserPageDrive(browserPageId: string, guest: Electron.WebContents): void {
  const drive = takeBrowserPageDrive(browserPageId)
  if (drive) {
    markDrive(guest, drive)
  }
  const own = driveByGuestId.get(guest.id)
  if (own) {
    noteBrowserPageDrive(browserPageId, own)
  }
}
