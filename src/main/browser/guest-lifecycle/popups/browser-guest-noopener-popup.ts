import type { WebContents } from 'electron'
import type { BrowserGuestInputGesture } from '../input/browser-guest-input-gesture'
import {
  isWebviewGuestWebContents,
  markBrowserSessionGuestPartitionPoisoned
} from '../browser-guest-shared-worker-guard'
import { parseBrowserPopupWindowFeatures } from './browser-popup-window-features'
import type { PopupChildWindowOptions } from './presentation/browser-popup-window-contract'
import { discardPopupChildWindow, popupChildOpener } from './presentation/popup-origin-bar-window'
import {
  allowNativeBrowserPopup,
  isNativeBrowserPopupRequest
} from './presentation/browser-popup-native-window'
import { SAFE_POPUP_WINDOW_OPTIONS } from './presentation/browser-popup-window-policy'

export function resolveGuestNoOpenerPopup(input: {
  source: WebContents
  gesture: BrowserGuestInputGesture
  url: string
  frameName?: string
  features?: string
  postBody?: Electron.PostBody | null
}) {
  const { source, gesture, postBody } = input
  const nav = gesture.consumeNoOpenerNavigation(input)
  const pf = parseBrowserPopupWindowFeatures(input.features)
  const noOpener = !postBody && isWebviewGuestWebContents(source) && (pf.noopener || nav !== null)
  const restricted = nav?.sandboxed || gesture.hasRestrictedSandbox(source.mainFrame, nav?.frame)
  const preserveSandbox = noOpener && restricted
  return {
    // Exclude POST (drops body and Lax/Strict CSRF checks); Electron loadURL has no initiator option for GET.
    isGuestNoOpener: noOpener && !preserveSandbox,
    preserveSandbox,
    suppressReferrer: pf.noreferrer || nav?.suppressReferrer === true,
    parsedFeatures: pf
  }
}

export type GuestNoOpenerPopupResolution = ReturnType<typeof resolveGuestNoOpenerPopup>

/** Builds the setWindowOpenHandler response for a local, server, or route guest child popup. */
export function buildManagedGuestChildPopupResponse(input: {
  guest: WebContents
  url: string
  frameName?: string
  disposition?: string
  features?: string
  referrer?: Electron.Referrer
  noOpener: GuestNoOpenerPopupResolution
  baseOptions?: Electron.BrowserWindowConstructorOptions
  shownToViewers?: boolean
  showWhenAppActive: boolean
  hasOwner: () => boolean
  onDirectStart?: () => void
  onDirectSettled?: () => void
  openDirect?: (options: PopupChildWindowOptions) => void
  tryOpenAsTabWithoutOpener?: (childOpener: Electron.WebFrameMain | null) => boolean
  nativeOpensAsTab?: boolean
  createChildWindow: (options: PopupChildWindowOptions) => WebContents
}): Electron.WindowOpenHandlerResponse {
  const { guest, showWhenAppActive, shownToViewers, noOpener } = input
  const safe =
    input.baseOptions ??
    (shownToViewers ? { ...SAFE_POPUP_WINDOW_OPTIONS, show: false } : SAFE_POPUP_WINDOW_OPTIONS)
  if (noOpener.isGuestNoOpener) {
    // Defer direct noopener creation outside Electron's synchronous CanCreateWindow handler (#56961).
    input.onDirectStart?.()
    const { noopener: _n, noreferrer: _r, ...bounds } = noOpener.parsedFeatures
    const webPreferences = { ...SAFE_POPUP_WINDOW_OPTIONS.webPreferences, session: guest.session }
    const httpReferrer = !noOpener.suppressReferrer && input.referrer?.url ? input.referrer : null
    const opts: PopupChildWindowOptions = {
      ...(input.baseOptions ?? { ...safe, webPreferences }),
      ...bounds,
      showWhenAppActive,
      loadInitialUrl: true,
      initialLoadOptions: httpReferrer ? { httpReferrer } : undefined
    }
    const open = input.openDirect ?? ((o) => void (input.hasOwner() && input.createChildWindow(o)))
    setImmediate(() => {
      try {
        void (!guest.isDestroyed() && open(opts))
      } finally {
        input.onDirectSettled?.()
      }
    })
    return { action: 'deny' }
  }
  void (noOpener.preserveSandbox && markBrowserSessionGuestPartitionPoisoned(guest.session))
  const openAsTab = (o: PopupChildWindowOptions, allowTab = true): WebContents | null => {
    const child = o.nativeWindow?.webContents ?? o.webContents
    if (isWebviewGuestWebContents(guest) && child?.opener === null) {
      markBrowserSessionGuestPartitionPoisoned(guest.session)
    }
    const ok = allowTab && !noOpener.preserveSandbox
    const tab = ok && input.tryOpenAsTabWithoutOpener?.(popupChildOpener(o))
    return tab ? discardPopupChildWindow(o, input.url) : null
  }
  if (isNativeBrowserPopupRequest(input)) {
    return allowNativeBrowserPopup({
      opener: guest,
      options: safe,
      background: input.disposition === 'background-tab',
      showWhenAppActive,
      canPresent: input.hasOwner,
      onCreated: (o) => openAsTab(o, input.nativeOpensAsTab !== false) ?? input.createChildWindow(o)
    })
  }
  // Restrict page-requested chrome so native popups remain verifiable and escapable.
  const childOpts = (o: PopupChildWindowOptions): PopupChildWindowOptions => {
    const webPreferences = { ...o.webPreferences, session: guest.session }
    return input.baseOptions
      ? o
      : { ...o, ...(shownToViewers ? { show: false } : {}), showWhenAppActive, webPreferences }
  }
  return {
    action: 'allow',
    overrideBrowserWindowOptions: input.baseOptions ?? SAFE_POPUP_WINDOW_OPTIONS,
    createWindow: (o: PopupChildWindowOptions) =>
      openAsTab(o) ?? input.createChildWindow(childOpts(o))
  }
}
