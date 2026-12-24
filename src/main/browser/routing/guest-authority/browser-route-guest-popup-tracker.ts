import type { WebContents } from 'electron'
import {
  browserPopupPageId,
  browserPopupPageWebContentsId
} from '../../guest-lifecycle/popups/browser-popup-page-id'
import type {
  BrowserRouteGuestLifecycleClaim,
  BrowserRoutePageGuestIdentity
} from './browser-route-page-authority'
import type {
  BrowserRouteGuestPopupController,
  BrowserRouteGuestPopupWindow
} from './browser-route-guest-popup-window-options'

export function resolveLiveBrowserRoutePopups<
  TState extends { guestAuthority: unknown; popups: BrowserRouteGuestPopupController | null }
>(
  guests: ReadonlyMap<number, TState>,
  claim: BrowserRouteGuestLifecycleClaim,
  isCurrent: (state: TState) => boolean
): BrowserRouteGuestPopupController | null {
  const state = guests.get(claim.registration.webContentsId)
  return state && state.guestAuthority === claim.guestAuthority && isCurrent(state)
    ? state.popups
    : null
}

export function createBrowserRoutePopupRegistryAccess<
  TState extends { guestAuthority: unknown; popups: BrowserRouteGuestPopupController | null }
>(
  guests: ReadonlyMap<number, TState>,
  isCurrent: (state: TState, registration: BrowserRoutePageGuestIdentity) => boolean
) {
  const resolve = (claim: BrowserRouteGuestLifecycleClaim) =>
    resolveLiveBrowserRoutePopups(guests, claim, (state) => isCurrent(state, claim.registration))
  return {
    listPopups: (claim: BrowserRouteGuestLifecycleClaim) => resolve(claim)?.listPopups() ?? [],
    hasPopup: (claim: BrowserRouteGuestLifecycleClaim, popupPageId: string) =>
      resolve(claim)?.hasPopup(popupPageId) ?? false,
    closePopup: (claim: BrowserRouteGuestLifecycleClaim, popupPageId: string) =>
      resolve(claim)?.closePopup(popupPageId) ?? false
  }
}

export type BrowserRouteGuestPopupSnapshot = Readonly<{
  browserPageId: string
  webContentsId: number
  url: string
  title: string
  loading: boolean
  revision: number
}>

export type BrowserRouteGuestPopupStateEvent = BrowserRouteGuestPopupSnapshot &
  Readonly<{
    openerWebContentsId: number
    state: 'open' | 'closed'
  }>

export type BrowserRoutePagePopupStateEvent = BrowserRouteGuestPopupStateEvent &
  Readonly<{ registration: BrowserRoutePageGuestIdentity }>

/** Keyed subscriber hub for route-guest popup lifecycle events. */
export class BrowserRoutePopupStateNotifier {
  private readonly listeners = new Map<
    string,
    Set<(event: BrowserRoutePagePopupStateEvent) => void>
  >()

  watch(
    browserPageId: string,
    listener: (event: BrowserRoutePagePopupStateEvent) => void
  ): () => void {
    let set = this.listeners.get(browserPageId)
    if (!set) {
      set = new Set()
      this.listeners.set(browserPageId, set)
    }
    set.add(listener)
    return () => {
      const current = this.listeners.get(browserPageId)
      if (!current) {
        return
      }
      current.delete(listener)
      if (current.size === 0) {
        this.listeners.delete(browserPageId)
      }
    }
  }

  emit(
    registration: BrowserRoutePageGuestIdentity | null,
    event: BrowserRouteGuestPopupStateEvent
  ): void {
    if (!registration) {
      return
    }
    const set = this.listeners.get(registration.browserPageId)
    if (!set || set.size === 0) {
      return
    }
    const payload: BrowserRoutePagePopupStateEvent = Object.freeze({ ...event, registration })
    for (const listener of set) {
      try {
        listener(payload)
      } catch {}
    }
  }
}

type TrackedPopup = {
  browserPageId: string
  webContentsId: number
  contents: WebContents
  window?: BrowserRouteGuestPopupWindow
  url: string
  title: string
  loading: boolean
  revision: number
  closed: boolean
  cleanupListeners: () => void
}

function isPopupContentsDestroyed(contents: WebContents): boolean {
  try {
    return Boolean(contents.isDestroyed?.())
  } catch {
    return true
  }
}

function readPopupFields(contents: WebContents): { url: string; title: string; loading: boolean } {
  let url = 'about:blank'
  let title = ''
  let loading = false
  try {
    url = contents.getURL?.() || 'about:blank'
  } catch {}
  try {
    title = contents.getTitle?.() ?? ''
  } catch {}
  try {
    loading = contents.isLoadingMainFrame?.() ?? false
  } catch {}
  return { url, title, loading }
}

/** Tracks live route-guest popups and emits monotonic open/update/closed state snapshots. */
export class BrowserRouteGuestPopupTracker {
  private readonly tracked = new Map<number, TrackedPopup>()

  constructor(
    private readonly opener: WebContents,
    private readonly isDisposed: () => boolean,
    private readonly onPopupState?: (event: BrowserRouteGuestPopupStateEvent) => void
  ) {}

  watch(contents: WebContents, popupWebContentsId: number): void {
    const initial = readPopupFields(contents)
    const entry: TrackedPopup = {
      browserPageId: browserPopupPageId(popupWebContentsId),
      webContentsId: popupWebContentsId,
      contents,
      url: initial.url,
      title: initial.title,
      loading: initial.loading,
      revision: 1,
      closed: false,
      cleanupListeners: () => {}
    }
    const refresh = (overrides?: Partial<{ title: string; loading: boolean }>): void => {
      if (entry.closed || this.isDisposed()) {
        return
      }
      const next = { ...readPopupFields(contents), ...overrides }
      if (next.url === entry.url && next.title === entry.title && next.loading === entry.loading) {
        return
      }
      entry.url = next.url
      entry.title = next.title
      entry.loading = next.loading
      entry.revision += 1
      this.emit(entry, 'open')
    }
    const onNavigate = (): void => refresh()
    const onInPageNavigate = (_event: Electron.Event, _url: string, isMainFrame: boolean): void => {
      if (isMainFrame) {
        refresh()
      }
    }
    const onStartLoading = (): void => refresh()
    const onStopLoading = (): void => refresh({ loading: false })
    const onTitleUpdated = (_event: Electron.Event, title: string): void => refresh({ title })
    try {
      contents.on('did-navigate', onNavigate)
      contents.on('did-navigate-in-page', onInPageNavigate)
      contents.on('did-start-loading', onStartLoading)
      contents.on('did-stop-loading', onStopLoading)
      contents.on('page-title-updated', onTitleUpdated)
    } catch {}
    entry.cleanupListeners = () => {
      try {
        contents.off('did-navigate', onNavigate)
        contents.off('did-navigate-in-page', onInPageNavigate)
        contents.off('did-start-loading', onStartLoading)
        contents.off('did-stop-loading', onStopLoading)
        contents.off('page-title-updated', onTitleUpdated)
      } catch {}
    }
    this.tracked.set(popupWebContentsId, entry)
    this.emit(entry, 'open')
  }

  attachWindow(popupWebContentsId: number, window: BrowserRouteGuestPopupWindow): boolean {
    const entry = this.tracked.get(popupWebContentsId)
    if (!entry || entry.closed) {
      return false
    }
    entry.window = window
    return true
  }

  markClosed(popupWebContentsId: number): void {
    const entry = this.tracked.get(popupWebContentsId)
    if (!entry || entry.closed) {
      return
    }
    entry.closed = true
    this.tracked.delete(popupWebContentsId)
    entry.cleanupListeners()
    entry.loading = false
    entry.revision += 1
    this.emit(entry, 'closed')
  }

  list(): readonly BrowserRouteGuestPopupSnapshot[] {
    const snapshots: BrowserRouteGuestPopupSnapshot[] = []
    for (const entry of this.tracked.values()) {
      if (entry.closed) {
        continue
      }
      const fields = readPopupFields(entry.contents)
      if (
        fields.url !== entry.url ||
        fields.title !== entry.title ||
        fields.loading !== entry.loading
      ) {
        entry.url = fields.url
        entry.title = fields.title
        entry.loading = fields.loading
        entry.revision += 1
      }
      snapshots.push({
        browserPageId: entry.browserPageId,
        webContentsId: entry.webContentsId,
        url: entry.url,
        title: entry.title,
        loading: entry.loading,
        revision: entry.revision
      })
    }
    return snapshots
  }

  has(popupPageId: string): boolean {
    const wcId = browserPopupPageWebContentsId(popupPageId)
    return wcId !== null && this.tracked.has(wcId)
  }

  close(popupPageId: string): boolean {
    const wcId = browserPopupPageWebContentsId(popupPageId)
    if (wcId === null) {
      return false
    }
    const entry = this.tracked.get(wcId)
    if (!entry || entry.closed) {
      return false
    }
    let closeThrew = false
    try {
      if (entry.window) {
        entry.window.close()
      } else {
        entry.contents.close()
      }
    } catch {
      closeThrew = true
    }
    if (isPopupContentsDestroyed(entry.contents)) {
      this.markClosed(wcId)
      return true
    }
    return !closeThrew
  }

  private emit(entry: TrackedPopup, state: 'open' | 'closed'): void {
    let openerWebContentsId = 0
    try {
      openerWebContentsId = this.opener.id
    } catch {
      return
    }
    try {
      this.onPopupState?.({
        openerWebContentsId,
        browserPageId: entry.browserPageId,
        webContentsId: entry.webContentsId,
        url: entry.url,
        title: entry.title,
        loading: state === 'closed' ? false : entry.loading,
        revision: entry.revision,
        state
      })
    } catch {}
  }
}
