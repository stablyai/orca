import type { WebContents } from 'electron'
import {
  browserPopupPageId,
  browserPopupPageWebContentsId
} from '../../guest-lifecycle/popups/browser-popup-page-id'
import type { BrowserRouteGuestPopupWindow } from './browser-route-guest-popup-window-options'
import type {
  BrowserRouteGuestPopupSnapshot,
  BrowserRouteGuestPopupStateEvent
} from './browser-route-popup-registry-access'

export {
  BrowserRoutePopupStateNotifier,
  createBrowserRoutePopupRegistryAccess,
  resolveLiveBrowserRoutePopups,
  type BrowserRouteGuestPopupSnapshot,
  type BrowserRouteGuestPopupStateEvent,
  type BrowserRoutePagePopupStateEvent
} from './browser-route-popup-registry-access'

const DEFAULT_POPUP_CLOSE_TIMEOUT_MS = 5_000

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
  closeWaiters: Set<(closed: boolean) => void>
  pendingClose?: Promise<boolean>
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
    private readonly onPopupState?: (event: BrowserRouteGuestPopupStateEvent) => void,
    private readonly closeTimeoutMs = DEFAULT_POPUP_CLOSE_TIMEOUT_MS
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
      cleanupListeners: () => {},
      closeWaiters: new Set()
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
    const waiters = [...entry.closeWaiters]
    entry.closeWaiters.clear()
    for (const resolve of waiters) {
      resolve(true)
    }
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

  async close(popupPageId: string, signal?: AbortSignal): Promise<boolean> {
    const wcId = browserPopupPageWebContentsId(popupPageId)
    if (wcId === null || signal?.aborted) {
      return false
    }
    const entry = this.tracked.get(wcId)
    if (!entry || entry.closed) {
      return false
    }
    if (isPopupContentsDestroyed(entry.contents)) {
      this.markClosed(wcId)
      return true
    }
    let pending = entry.pendingClose
    if (!pending) {
      let settledSync = false
      pending = this.startClose(wcId, entry, () => {
        settledSync = true
        if (entry.pendingClose === pending) {
          entry.pendingClose = undefined
        }
      })
      if (!settledSync && !entry.closed) {
        entry.pendingClose = pending
      }
    }
    if (!signal) {
      return pending
    }
    return new Promise<boolean>((resolve) => {
      const onAbort = (): void => resolve(false)
      signal.addEventListener('abort', onAbort, { once: true })
      void pending.then((confirmed) => {
        signal.removeEventListener('abort', onAbort)
        resolve(confirmed)
      })
    })
  }

  private startClose(wcId: number, entry: TrackedPopup, onSettled: () => void): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | null = null
      const onDestroyed = (): void => this.markClosed(wcId)
      const finish = (confirmed: boolean): void => {
        if (settled) {
          return
        }
        settled = true
        if (timer !== null) {
          clearTimeout(timer)
          timer = null
        }
        entry.closeWaiters.delete(finish)
        try {
          entry.contents.off?.('destroyed', onDestroyed)
        } catch {}
        onSettled()
        resolve(confirmed)
      }
      entry.closeWaiters.add(finish)
      try {
        entry.contents.once?.('destroyed', onDestroyed)
      } catch {}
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
      if (entry.closed || isPopupContentsDestroyed(entry.contents)) {
        this.markClosed(wcId)
        finish(true)
        return
      }
      if (closeThrew) {
        finish(false)
        return
      }
      timer = setTimeout(() => finish(false), this.closeTimeoutMs)
    })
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
