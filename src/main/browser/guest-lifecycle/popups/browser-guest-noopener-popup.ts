import type { WebContents } from 'electron'
import type { BrowserGuestInputGesture } from '../input/browser-guest-input-gesture'
import {
  isWebviewGuestWebContents,
  markBrowserSessionGuestPartitionPoisoned
} from '../browser-guest-shared-worker-guard'
import { resolveBrowserPopupHttpReferrer } from '../browser-page-initial-referrer'
import { parseBrowserPopupWindowFeatures } from './browser-popup-window-features'
import type { PopupChildWindowOptions } from './presentation/browser-popup-window-contract'
import { discardPopupChildWindow, popupChildOpener } from './presentation/popup-origin-bar-window'
import {
  allowNativeBrowserPopup,
  isNativeBrowserPopupRequest
} from './presentation/browser-popup-native-window'
import { SAFE_POPUP_WINDOW_OPTIONS } from './presentation/browser-popup-window-policy'

type NavFields = { url: string; frameName?: string; features?: string }
type ResolveReq = NavFields & {
  source: WebContents
  gesture: BrowserGuestInputGesture
  postBody?: Electron.PostBody | null
  referrer?: Electron.Referrer
}
export function resolveGuestNoOpenerPopup(input: ResolveReq) {
  const { source, gesture, postBody } = input
  const nav = gesture.consumeNoOpenerNavigation(input)
  const pf = parseBrowserPopupWindowFeatures(input.features)
  const noOpener = !postBody && isWebviewGuestWebContents(source) && (pf.noopener || nav !== null)
  const restricted = nav?.sandboxed || gesture.hasRestrictedSandbox(source.mainFrame, nav?.frame)
  const preserveSandbox = noOpener && restricted
  const suppressReferrer = pf.noreferrer || nav?.suppressReferrer === true
  return {
    // Exclude POST (drops body and Lax/Strict CSRF checks); Electron loadURL has no initiator option for GET.
    isGuestNoOpener: noOpener && !preserveSandbox,
    preserveSandbox,
    suppressReferrer,
    httpReferrer: resolveBrowserPopupHttpReferrer(input.referrer, suppressReferrer),
    parsedFeatures: pf
  }
}

export type GuestNoOpenerPopupResolution = ReturnType<typeof resolveGuestNoOpenerPopup>

type Opts = PopupChildWindowOptions
type ManagedPopupInput = NavFields &
  Partial<Record<'onDirectStart' | 'onDirectSettled', () => void>> & {
    guest: WebContents
    disposition?: string
    referrer?: Electron.Referrer
  } & {
    noOpener: GuestNoOpenerPopupResolution
    baseOptions?: Electron.BrowserWindowConstructorOptions
  } & { shownToViewers?: boolean; showWhenAppActive: boolean; nativeOpensAsTab?: boolean } & {
    hasOwner: () => boolean
    openDirect?: (o: Opts) => void
  } & { tryOpenAsTabWithoutOpener?: (o: Electron.WebFrameMain | null) => boolean } & {
    createChildWindow: (o: Opts) => WebContents
  }

/** Builds the setWindowOpenHandler response for a local, server, or route guest child popup. */
export function buildManagedGuestChildPopupResponse(
  input: ManagedPopupInput
): Electron.WindowOpenHandlerResponse {
  const { guest, showWhenAppActive, shownToViewers, noOpener } = input
  const hidden = shownToViewers ? { show: false } : {}
  const safe = input.baseOptions ?? { ...SAFE_POPUP_WINDOW_OPTIONS, ...hidden }
  if (noOpener.isGuestNoOpener) {
    // Defer direct noopener creation outside Electron's synchronous CanCreateWindow handler (#56961).
    input.onDirectStart?.()
    const { noopener: _n, noreferrer: _r, ...bounds } = noOpener.parsedFeatures
    const webPreferences = { ...SAFE_POPUP_WINDOW_OPTIONS.webPreferences, session: guest.session }
    const { httpReferrer } = noOpener
    const base = input.baseOptions ?? { ...safe, webPreferences }
    const init = httpReferrer ? { initialLoadOptions: { httpReferrer } } : {}
    const placed = { ...base, ...bounds, openerPage: guest }
    const opts: Opts = { ...placed, showWhenAppActive, loadInitialUrl: true, ...init }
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
    const noOp = isWebviewGuestWebContents(guest) && child?.opener === null
    void (noOp && markBrowserSessionGuestPartitionPoisoned(guest.session))
    const ok = allowTab && !noOpener.preserveSandbox
    const tab = ok && input.tryOpenAsTabWithoutOpener?.(popupChildOpener(o))
    return tab ? discardPopupChildWindow(o, input.url) : null
  }
  if (isNativeBrowserPopupRequest(input)) {
    const canConvertToTab =
      input.nativeOpensAsTab !== false &&
      !noOpener.preserveSandbox &&
      Boolean(input.tryOpenAsTabWithoutOpener)
    return allowNativeBrowserPopup({
      opener: guest,
      options: safe,
      background: input.disposition === 'background-tab',
      showWhenAppActive,
      deferShow: canConvertToTab,
      canPresent: input.hasOwner,
      onCreated: (o) => openAsTab(o, input.nativeOpensAsTab !== false) ?? input.createChildWindow(o)
    })
  }
  // Restrict page-requested chrome so native popups remain verifiable and escapable.
  const childOpts = (o: PopupChildWindowOptions): PopupChildWindowOptions => {
    const webPreferences = { ...o.webPreferences, session: guest.session }
    const placed = { ...o, openerPage: guest }
    return input.baseOptions ? placed : { ...placed, ...hidden, showWhenAppActive, webPreferences }
  }
  return {
    action: 'allow',
    overrideBrowserWindowOptions: input.baseOptions ?? SAFE_POPUP_WINDOW_OPTIONS,
    createWindow: (o: Opts) => openAsTab(o) ?? input.createChildWindow(childOpts(o))
  }
}
