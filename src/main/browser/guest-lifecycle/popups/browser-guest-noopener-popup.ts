import type { WebContents } from 'electron'
import type { BrowserGuestInputGesture } from '../input/browser-guest-input-gesture'
import {
  isWebviewGuestWebContents,
  markBrowserSessionGuestPartitionPoisoned
} from '../browser-guest-shared-worker-guard'
import {
  buildPopupInitialLoadOptions,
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
  features?: string
  postBody?: Electron.PostBody | null
}): GuestNoOpenerPopupResolution {
  const noOpenerNavigation = input.gesture.consumeNoOpenerNavigation({
    url: input.url,
    postBody: input.postBody
  })
  const parsedFeatures = parseBrowserPopupWindowFeatures(input.features)
  return {
    isGuestNoOpener:
      isWebviewGuestWebContents(input.source) &&
      (parsedFeatures.noopener || noOpenerNavigation !== null),
    suppressReferrer: parsedFeatures.noreferrer || noOpenerNavigation?.suppressReferrer === true,
    parsedFeatures
  }
}

export function buildDirectNoOpenerPopupOptions(input: {
  baseOptions: Electron.BrowserWindowConstructorOptions
  resolution: GuestNoOpenerPopupResolution
  referrer?: Electron.Referrer
  postBody?: Electron.PostBody | null
  showWhenAppActive: boolean
  hideWindow?: boolean
}): PopupChildWindowOptions {
  const { parsedFeatures, suppressReferrer } = input.resolution
  return {
    ...input.baseOptions,
    ...(parsedFeatures.width !== undefined ? { width: parsedFeatures.width } : {}),
    ...(parsedFeatures.height !== undefined ? { height: parsedFeatures.height } : {}),
    ...(parsedFeatures.x !== undefined ? { x: parsedFeatures.x } : {}),
    ...(parsedFeatures.y !== undefined ? { y: parsedFeatures.y } : {}),
    ...(input.hideWindow ? { show: false } : {}),
    showWhenAppActive: input.showWhenAppActive,
    loadInitialUrl: true,
    initialLoadOptions: buildPopupInitialLoadOptions({
      referrer: input.referrer,
      postBody: input.postBody,
      suppressReferrer
    })
  }
}

/** Defers direct noopener popup creation outside Electron's synchronous CanCreateWindow handler (#56961). */
export function scheduleDirectNoOpenerPopup(input: {
  source: WebContents
  baseOptions: Electron.BrowserWindowConstructorOptions
  resolution: GuestNoOpenerPopupResolution
  referrer?: Electron.Referrer
  postBody?: Electron.PostBody | null
  showWhenAppActive: boolean
  hideWindow?: boolean
  open: (options: PopupChildWindowOptions) => void
  onSettled?: () => void
}): void {
  const directOptions = buildDirectNoOpenerPopupOptions(input)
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
  postBody?: Electron.PostBody | null
  noOpener: GuestNoOpenerPopupResolution
  shownToViewers: boolean
  showWhenAppActive: boolean
  hasOwner: () => boolean
  tryOpenAsTabWithoutOpener: (childOpener: Electron.WebFrameMain | null) => boolean
  createChildWindow: (options: PopupChildWindowOptions) => WebContents
}): Electron.WindowOpenHandlerResponse {
  if (input.noOpener.isGuestNoOpener) {
    scheduleDirectNoOpenerPopup({
      source: input.guest,
      baseOptions: {
        ...SAFE_POPUP_WINDOW_OPTIONS,
        webPreferences: {
          ...SAFE_POPUP_WINDOW_OPTIONS.webPreferences,
          session: input.guest.session
        }
      },
      resolution: input.noOpener,
      referrer: input.referrer,
      postBody: input.postBody,
      showWhenAppActive: input.showWhenAppActive,
      hideWindow: input.shownToViewers,
      open: (directOptions) => {
        if (input.hasOwner()) {
          input.createChildWindow(directOptions)
        }
      }
    })
    return { action: 'deny' }
  }
  const openAsTabWithoutOpener = (options: PopupChildWindowOptions): WebContents | null => {
    noteGuestNoOpenerPopupChild(input.guest, options)
    return input.tryOpenAsTabWithoutOpener(popupChildOpener(options))
      ? discardPopupChildWindow(options, input.url)
      : null
  }
  if (
    isNativeBrowserPopupRequest({
      disposition: input.disposition,
      features: input.features,
      frameName: input.frameName
    })
  ) {
    return allowNativeBrowserPopup({
      opener: input.guest,
      options: input.shownToViewers
        ? { ...SAFE_POPUP_WINDOW_OPTIONS, show: false }
        : SAFE_POPUP_WINDOW_OPTIONS,
      background: input.disposition === 'background-tab',
      showWhenAppActive: input.showWhenAppActive,
      canPresent: input.hasOwner,
      onCreated: (options) => openAsTabWithoutOpener(options) ?? input.createChildWindow(options)
    })
  }
  // Restrict page-requested chrome so native popups remain verifiable and escapable.
  return {
    action: 'allow',
    overrideBrowserWindowOptions: SAFE_POPUP_WINDOW_OPTIONS,
    createWindow: (options: PopupChildWindowOptions) =>
      openAsTabWithoutOpener(options) ??
      input.createChildWindow({
        ...options,
        ...(input.shownToViewers ? { show: false } : {}),
        showWhenAppActive: input.showWhenAppActive,
        // Bind link-created contents to the opener's session.
        webPreferences: { ...options.webPreferences, session: input.guest.session }
      })
  }
}

/** Records session partition poisoning if an unintercepted guest CreateNewWindow produced a noopener child. */
export function noteGuestNoOpenerPopupChild(
  source: WebContents,
  options: PopupChildWindowOptions
): void {
  if (
    isWebviewGuestWebContents(source) &&
    options.webContents &&
    options.webContents.opener === null
  ) {
    markBrowserSessionGuestPartitionPoisoned(source.session)
  }
}
