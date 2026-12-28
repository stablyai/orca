import type { BrowserWindow, Session, WebContents } from 'electron'

export type BrowserExtensionRuntimeHooks = {
  trackMainWindow: (window: BrowserWindow) => void
  recordActivePage: (browserPageId: string) => void
  announceRegisteredTab: (browserPageId: string, webContentsId: number) => void
  noteWindowSessionSaveUnchanged: (hostId?: string | null) => void
  getSessionForProfile: (profileId: string) => Session | null
  isEnabledInProfile: (profileId: string, extensionId: string) => boolean
  holdWebviewFirstLoad: (
    sender: WebContents,
    profileId: string,
    params: Record<string, string>
  ) => void
  observeGuestContents: (contents: WebContents) => void
  linkToRouteSession: (targetSession: Session) => string | null
  isSidePanelAttachMarker: (src: string) => boolean
  admitSidePanelAttach: (src: string, senderWebContentsId: number, partition: string) => boolean
  startSidePanelGuest: (guest: WebContents) => boolean
  associateSidePanelGuest: (guest: WebContents) => void
}

let registeredHooks: BrowserExtensionRuntimeHooks | null = null
let pendingMainWindow: BrowserWindow | null = null
let pendingActiveBrowserPageId: string | null = null

/** Registers the real extension lifecycle hooks once browser extension support loads. */
export function registerBrowserExtensionRuntimeHooks(hooks: BrowserExtensionRuntimeHooks): void {
  registeredHooks = hooks
  const mainWindow = pendingMainWindow
  pendingMainWindow = null
  if (mainWindow && !mainWindow.isDestroyed()) {
    hooks.trackMainWindow(mainWindow)
  }
  const activePageId = pendingActiveBrowserPageId
  pendingActiveBrowserPageId = null
  if (activePageId) {
    hooks.recordActivePage(activePageId)
  }
}

export function trackBrowserExtensionMainWindowIfLoaded(window: BrowserWindow): void {
  if (registeredHooks) {
    registeredHooks.trackMainWindow(window)
    return
  }
  pendingMainWindow = window
  window.once('closed', () => {
    if (pendingMainWindow === window) {
      pendingMainWindow = null
    }
  })
}

export function recordActiveBrowserPageIfLoaded(browserPageId: string): void {
  if (registeredHooks) {
    registeredHooks.recordActivePage(browserPageId)
    return
  }
  pendingActiveBrowserPageId = browserPageId
}

export function announceRegisteredBrowserExtensionTabIfLoaded(
  browserPageId: string,
  webContentsId: number
): void {
  registeredHooks?.announceRegisteredTab(browserPageId, webContentsId)
}

export function noteWindowSessionSaveUnchangedIfLoaded(hostId?: string | null): void {
  registeredHooks?.noteWindowSessionSaveUnchanged(hostId)
}

export function getBrowserExtensionSessionForProfileIfLoaded(profileId: string): Session | null {
  return registeredHooks?.getSessionForProfile(profileId) ?? null
}

export function isBrowserExtensionEnabledInProfileIfLoaded(
  profileId: string,
  extensionId: string
): boolean {
  return registeredHooks?.isEnabledInProfile(profileId, extensionId) ?? false
}

export function holdWebviewFirstLoadForExtensionsIfLoaded(
  sender: WebContents,
  profileId: string,
  params: Record<string, string>
): void {
  registeredHooks?.holdWebviewFirstLoad(sender, profileId, params)
}

export function observeBrowserExtensionGuestIfLoaded(contents: WebContents): void {
  registeredHooks?.observeGuestContents(contents)
}

export function linkBrowserExtensionsToRouteSessionIfLoaded(targetSession: Session): string | null {
  return registeredHooks?.linkToRouteSession(targetSession) ?? null
}

export function isBrowserExtensionSidePanelAttachMarkerIfLoaded(src: string): boolean {
  return registeredHooks?.isSidePanelAttachMarker(src) ?? false
}

export function admitBrowserExtensionSidePanelAttachIfLoaded(
  src: string,
  senderWebContentsId: number,
  partition: string
): boolean {
  return registeredHooks?.admitSidePanelAttach(src, senderWebContentsId, partition) ?? false
}

export function startBrowserExtensionSidePanelGuestIfLoaded(guest: WebContents): boolean {
  return registeredHooks?.startSidePanelGuest(guest) ?? false
}

export function associateBrowserExtensionSidePanelGuestIfLoaded(guest: WebContents): void {
  registeredHooks?.associateSidePanelGuest(guest)
}
