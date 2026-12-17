import {
  HISTORY_SWIPE_AVAILABILITY_CHANNEL,
  readHistorySwipeAvailability,
  type HistorySwipeAvailability,
  type HistorySwipeDirection,
  type HistorySwipeIndicatorState,
  type HistorySwipeUpdate
} from '../../../../shared/history-swipe/history-swipe-gesture'

export type HistorySwipeAppSurfaceTarget = {
  /** Streamed remote browser page whose history lives on its own host. */
  remotePageId?: string
  /** Open BotItemPane instance exited by a back swipe. */
  botItemPaneId?: string
}

const appHistoryAvailability = new WeakMap<Electron.WebContents, HistorySwipeAvailability>()

function canPageGo(guest: Electron.WebContents, direction: HistorySwipeDirection): boolean {
  if (guest.isDestroyed()) {
    return false
  }
  const history = guest.navigationHistory
  return direction === 'back' ? history.canGoBack() : history.canGoForward()
}

export function canAppHistorySwipe(
  renderer: Electron.WebContents | null | undefined,
  direction: HistorySwipeDirection
): boolean {
  const availability = renderer ? appHistoryAvailability.get(renderer) : undefined
  if (!availability) {
    return true
  }
  return availability[direction]
}

export function canHistorySwipeNavigate(
  renderer: Electron.WebContents | null | undefined,
  direction: HistorySwipeDirection,
  page?: { guest: Electron.WebContents; browserPageId: string }
): boolean {
  // Why: without a live renderer nothing can show the arrow or navigate, so don't freeze scrolling.
  if (!renderer || renderer.isDestroyed()) {
    return false
  }
  if (page) {
    if (page.guest.isDestroyed()) {
      return false
    }
    if (canPageGo(page.guest, direction)) {
      return true
    }
  }
  return canAppHistorySwipe(renderer, direction)
}

/** Tracks each window renderer's app-history availability so unavailable swipes don't freeze scrolling. */
export function trackAppHistorySwipeAvailability(host: Electron.WebContents): () => void {
  if (process.platform !== 'darwin') {
    return () => {}
  }
  const onMessage = (event: Electron.IpcMainEvent, channel: string, ...args: unknown[]): void => {
    if (
      channel !== HISTORY_SWIPE_AVAILABILITY_CHANNEL ||
      host.isDestroyed() ||
      !host.mainFrame ||
      event.senderFrame !== host.mainFrame
    ) {
      return
    }
    const availability = readHistorySwipeAvailability(args[0])
    if (availability) {
      appHistoryAvailability.set(host, availability)
    }
  }
  const onNavigation = (
    details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>
  ): void => {
    if (details.isMainFrame && !details.isSameDocument) {
      appHistoryAvailability.delete(host)
    }
  }
  host.on('ipc-message', onMessage)
  host.on('did-start-navigation', onNavigation)
  return () => {
    appHistoryAvailability.delete(host)
    if (!host.isDestroyed()) {
      host.off('ipc-message', onMessage)
      host.off('did-start-navigation', onNavigation)
    }
  }
}

/** The one routing for every swipe source: a page's or open pane's history when available, else workspace history. */
export function sendHistoryNavigation(
  renderer: Electron.WebContents | null | undefined,
  direction: HistorySwipeDirection,
  page?: { guest: Electron.WebContents; browserPageId: string },
  appTarget?: HistorySwipeAppSurfaceTarget
): void {
  if (!renderer || renderer.isDestroyed()) {
    return
  }
  if (page) {
    if (page.guest.isDestroyed()) {
      return
    }
    if (canPageGo(page.guest, direction)) {
      renderer.send('ui:browserHistoryNavigate', { browserPageId: page.browserPageId, direction })
      return
    }
  } else {
    if (appTarget?.remotePageId) {
      renderer.send('ui:browserHistoryNavigate', {
        browserPageId: appTarget.remotePageId,
        direction
      })
      return
    }
    if (appTarget?.botItemPaneId && direction === 'back') {
      renderer.send('ui:botItemHistoryBack', appTarget.botItemPaneId)
      return
    }
  }
  renderer.send('ui:worktreeHistoryNavigate', direction)
}

/** Shows the swipe indicator in the window that owns the swipe, and navigates on commit. */
export function routeHistorySwipe(
  renderer: Electron.WebContents | null | undefined,
  update: HistorySwipeUpdate,
  page?: { guest: Electron.WebContents; browserPageId: string }
): void {
  if (!renderer || renderer.isDestroyed()) {
    return
  }
  if (page && page.guest.isDestroyed()) {
    renderer.send('ui:historySwipe', null)
    return
  }
  let indicator: HistorySwipeIndicatorState | null = null
  // Why: when the page has no history in this direction, fall through to Orca's app history (browserPageId: null).
  if (update.kind === 'progress') {
    const browserPageId = page
      ? canPageGo(page.guest, update.direction)
        ? page.browserPageId
        : null
      : (update.remotePageId ?? null)
    const botItemPaneId =
      !page && !browserPageId && update.direction === 'back' ? (update.botItemPaneId ?? null) : null
    indicator = {
      direction: update.direction,
      progress: update.progress,
      browserPageId,
      ...(botItemPaneId ? { botItemPaneId } : {})
    }
  }
  renderer.send('ui:historySwipe', indicator)
  if (update.kind === 'commit') {
    sendHistoryNavigation(renderer, update.direction, page, {
      remotePageId: update.remotePageId,
      botItemPaneId: update.botItemPaneId
    })
  }
}
