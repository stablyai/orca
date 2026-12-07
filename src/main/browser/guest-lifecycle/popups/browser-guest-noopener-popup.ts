import type { WebContents } from 'electron'
import type { BrowserGuestInputGesture } from '../input/browser-guest-input-gesture'
import {
  isWebviewGuestWebContents,
  markBrowserSessionGuestPartitionPoisoned
} from '../browser-guest-shared-worker-guard'
import {
  parseBrowserPopupWindowFeatures,
  type ParsedBrowserPopupWindowFeatures
} from './browser-popup-window-features'
import type { PopupChildWindowOptions } from './presentation/browser-popup-window-contract'
import { discardPopupChildWindow, popupChildOpener } from './presentation/popup-origin-bar-window'
import {
  allowNativeBrowserPopup,
  isNativeBrowserPopupRequest
} from './presentation/browser-popup-native-window'
import { SAFE_POPUP_WINDOW_OPTIONS } from './presentation/browser-popup-window-policy'

export type GuestNoOpenerPopupResolution = {
  isGuestNoOpener: boolean
  suppressReferrer: boolean
  parsedFeatures: ParsedBrowserPopupWindowFeatures
}

export function resolveGuestNoOpenerPopup(input: {
  source: WebContents
  gesture: BrowserGuestInputGesture
  url: string
  frameName?: string
  features?: string
  postBody?: Electron.PostBody | null
}): GuestNoOpenerPopupResolution {
  const nav = input.gesture.consumeNoOpenerNavigation(input)
  const parsedFeatures = parseBrowserPopupWindowFeatures(input.features)
  return {
    // Exclude POST (drops body and Lax/Strict CSRF checks); Electron loadURL has no initiator option for GET.
    isGuestNoOpener:
      !input.postBody &&
      isWebviewGuestWebContents(input.source) &&
      (parsedFeatures.noopener || nav !== null),
    suppressReferrer: parsedFeatures.noreferrer || nav?.suppressReferrer === true,
    parsedFeatures
  }
}

/** Defers direct noopener popup creation outside Electron's synchronous CanCreateWindow handler (#56961). */
export function scheduleDirectNoOpenerPopup(input: {
  source: WebContents
  baseOptions: Electron.BrowserWindowConstructorOptions
  resolution: GuestNoOpenerPopupResolution
  referrer?: Electron.Referrer
  showWhenAppActive: boolean
  open: (options: PopupChildWindowOptions) => void
  onSettled?: () => void
}): void {
  const {
    parsedFeatures: { noopener: _n, noreferrer: _r, ...bounds },
    suppressReferrer
  } = input.resolution
  const directOptions: PopupChildWindowOptions = {
    ...input.baseOptions,
    ...bounds,
    showWhenAppActive: input.showWhenAppActive,
    loadInitialUrl: true,
    initialLoadOptions:
      !suppressReferrer && input.referrer?.url ? { httpReferrer: input.referrer } : undefined
  }
  setImmediate(() => {
    try {
      if (!input.source.isDestroyed()) {
        input.open(directOptions)
      }
    } finally {
      input.onSettled?.()
    }
  })
}

/** Builds the setWindowOpenHandler response for a local/server guest popup that is eligible for a child window. */
export function buildManagedGuestChildPopupResponse(input: {
  guest: WebContents
  url: string
  frameName: string
  disposition: string
  features: string
  referrer: Electron.Referrer
  noOpener: GuestNoOpenerPopupResolution
  shownToViewers: boolean
  showWhenAppActive: boolean
  hasOwner: () => boolean
  tryOpenAsTabWithoutOpener: (childOpener: Electron.WebFrameMain | null) => boolean
  createChildWindow: (options: PopupChildWindowOptions) => WebContents
}): Electron.WindowOpenHandlerResponse {
  const { guest, showWhenAppActive, shownToViewers } = input
  const safeOptions = shownToViewers
    ? { ...SAFE_POPUP_WINDOW_OPTIONS, show: false }
    : SAFE_POPUP_WINDOW_OPTIONS
  if (input.noOpener.isGuestNoOpener) {
    scheduleDirectNoOpenerPopup({
      source: guest,
      baseOptions: {
        ...safeOptions,
        webPreferences: { ...SAFE_POPUP_WINDOW_OPTIONS.webPreferences, session: guest.session }
      },
      resolution: input.noOpener,
      referrer: input.referrer,
      showWhenAppActive,
      open: (opts) => void (input.hasOwner() && input.createChildWindow(opts))
    })
    return { action: 'deny' }
  }
  const openAsTab = (options: PopupChildWindowOptions): WebContents | null => {
    noteGuestNoOpenerPopupChild(guest, options)
    return input.tryOpenAsTabWithoutOpener(popupChildOpener(options))
      ? discardPopupChildWindow(options, input.url)
      : null
  }
  if (isNativeBrowserPopupRequest(input)) {
    return allowNativeBrowserPopup({
      opener: guest,
      options: safeOptions,
      background: input.disposition === 'background-tab',
      showWhenAppActive,
      canPresent: input.hasOwner,
      onCreated: (options) => openAsTab(options) ?? input.createChildWindow(options)
    })
  }
  // Restrict page-requested chrome so native popups remain verifiable and escapable.
  return {
    action: 'allow',
    overrideBrowserWindowOptions: SAFE_POPUP_WINDOW_OPTIONS,
    createWindow: (options: PopupChildWindowOptions) =>
      openAsTab(options) ??
      input.createChildWindow({
        ...options,
        ...(shownToViewers ? { show: false } : {}),
        showWhenAppActive,
        webPreferences: { ...options.webPreferences, session: guest.session }
      })
  }
}

/** Records session partition poisoning if an unintercepted guest CreateNewWindow produced a noopener child. */
export function noteGuestNoOpenerPopupChild(
  source: WebContents,
  options: PopupChildWindowOptions
): void {
  if (isWebviewGuestWebContents(source) && options.webContents?.opener === null) {
    markBrowserSessionGuestPartitionPoisoned(source.session)
  }
}
