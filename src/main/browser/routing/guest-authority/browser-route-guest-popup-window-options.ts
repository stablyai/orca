import type { Session, WebContents } from 'electron'
import type { ObservedBrowserGuestGesture } from '../../guest-lifecycle/input/browser-guest-input-gesture'
import type { NewBrowserTabPopupRequest } from '../../guest-lifecycle/popups/browser-popup-new-tab-intent'
import type { PopupChildWindowOptions } from '../../guest-lifecycle/popups/presentation/browser-popup-window-contract'
import type {
  BrowserRouteGuestPopupSnapshot,
  BrowserRouteGuestPopupStateEvent
} from './browser-route-guest-popup-tracker'

export type BrowserRouteGuestPopupWindow = {
  contentWebContents: WebContents
  close: () => void
  onClosed: (listener: () => void) => void
}

export type BrowserRouteGuestPopupRequest = {
  url?: string
  referrer?: Electron.Referrer
  postBody?: Electron.PostBody | null
  disposition?: string
  features?: string
  frameName?: string
}

export type BrowserRouteGuestPopupDependencies = {
  getPartitionForSession: (session: Session) => string | null
  reportBlockedPopup?: (input: { openerWebContentsId: number; url: string }) => void
  reportOpenedPopup?: (input: { openerWebContentsId: number; url: string }) => void
  onPopupState?: (event: BrowserRouteGuestPopupStateEvent) => void
  popupReleased?: (opener: WebContents) => void
  openNewTabPopup?: (
    source: WebContents,
    request: NewBrowserTabPopupRequest,
    observed: ObservedBrowserGuestGesture | null,
    childOpener?: Electron.WebFrameMain | null
  ) => boolean
  releaseAgentLead?: (openerWebContentsId: number) => void
  isAgentCommandShownHere?: (webContentsId: number) => boolean
  isPersonCommandRunning?: (webContentsId: number) => boolean
  openPopupWindow?: (
    options: PopupChildWindowOptions,
    targetUrl: string,
    prepareContent: (contents: WebContents) => boolean
  ) => BrowserRouteGuestPopupWindow
  closePopupTimeoutMs?: number
}

export type BrowserRouteGuestPopupController = {
  windowOpenHandler: (details?: BrowserRouteGuestPopupRequest) => Electron.WindowOpenHandlerResponse
  listPopups: () => readonly BrowserRouteGuestPopupSnapshot[]
  hasPopup: (popupPageId: string) => boolean
  closePopup: (popupPageId: string, signal?: AbortSignal) => Promise<boolean>
  closeAll: () => void
  dispose: () => void
}

// Allow OAuth sizing without deceptive or inescapable native chrome.
export const ROUTE_POPUP_WINDOW_OPTIONS = {
  alwaysOnTop: false,
  closable: true,
  focusable: true,
  frame: true,
  fullscreen: false,
  kiosk: false,
  modal: false,
  movable: true,
  opacity: 1,
  show: true,
  simpleFullscreen: false,
  skipTaskbar: false,
  titleBarStyle: 'default',
  transparent: false,
  webPreferences: {
    allowRunningInsecureContent: false,
    contextIsolation: true,
    nodeIntegration: false,
    // Sandboxed and without Node, this only runs the session's preloads (the passkey watch) in iframes.
    nodeIntegrationInSubFrames: true,
    sandbox: true,
    webviewTag: false
  }
} satisfies Electron.BrowserWindowConstructorOptions
