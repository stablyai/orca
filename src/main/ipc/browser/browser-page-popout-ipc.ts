import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { KeybindingService } from '../../keybindings/keybinding-service'
import type { Store } from '../../persistence/loading-store/store'
import { createStoreNativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import {
  closeBrowserPagePopout,
  createOrFocusBrowserPagePopout,
  findBrowserPagePopoutByRenderer,
  getBrowserPagePopoutWindow,
  onBrowserPagePopoutOpenChanged
} from '../../window/browser-page-popout-window'
import { browserManager } from '../../browser/guest-lifecycle/manager/browser-manager'
import { captureBrowserPageHistoryForHandoff } from '../../browser/guest-lifecycle/browser-page-history-handoff'
import { getTrustedUIRendererWebContents, isTrustedUIRenderer } from '../ui'
import {
  isBrowserPopoutIntent,
  type BrowserPopoutSnapshot
} from '../../../shared/browser/popout/browser-page-popout'

// Replayed to a popout that mounts after the last publish; dropped when its window closes.
const lastSnapshotByPageId = new Map<string, BrowserPopoutSnapshot>()

function hasId(value: unknown, id?: string): value is { id: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'id' in value &&
    typeof value.id === 'string' &&
    (id === undefined || value.id === id)
  )
}

function isSnapshotShape(value: unknown): value is BrowserPopoutSnapshot {
  if (!value || typeof value !== 'object') {
    return false
  }
  if (!('pageId' in value) || !('page' in value) || !('workspace' in value)) {
    return false
  }
  return (
    typeof value.pageId === 'string' &&
    hasId(value.page, value.pageId) &&
    hasId(value.workspace) &&
    'annotations' in value &&
    Array.isArray(value.annotations)
  )
}

// Why: the popout's webContents teardown forgets every page it owns, history included.
function handPopoutHistoryBackToMain(pageId: string): void {
  const popout = getBrowserPagePopoutWindow(pageId)
  const mainRenderer = getTrustedUIRendererWebContents()
  if (!popout || !mainRenderer) {
    return
  }
  const guest = browserManager.getAuthorizedGuest(pageId, popout.webContents.id)
  if (guest && captureBrowserPageHistoryForHandoff(pageId, guest, mainRenderer.id)) {
    browserManager.unregisterGuest(pageId, 'guest-destroyed')
  }
}

export function registerBrowserPagePopoutHandlers(
  store: Store,
  keybindings?: KeybindingService,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  const nativeSettings = createStoreNativeSettingsProjection(store)
  if (ipc === ipcMain) {
    for (const channel of [
      'browserPopout:open',
      'browserPopout:close',
      'browserPopout:publishState',
      'browserPopout:requestState',
      'browserPopout:sendIntent',
      'browserPopout:prepareHandoff'
    ]) {
      ipcMain.removeHandler(channel)
    }
  }

  onBrowserPagePopoutOpenChanged((pageId, open) => {
    if (!open) {
      lastSnapshotByPageId.delete(pageId)
    }
    getTrustedUIRendererWebContents()?.send('browserPopout:openChanged', { pageId, open })
  })

  ipc.handle('browserPopout:open', (event, pageId: unknown): boolean => {
    if (!isTrustedUIRenderer(event.sender) || typeof pageId !== 'string' || pageId === '') {
      return false
    }
    createOrFocusBrowserPagePopout(pageId, nativeSettings, {
      getKeybindings: () => keybindings?.getOverrides(),
      beforeClose: () => handPopoutHistoryBackToMain(pageId)
    })
    return true
  })

  // The main renderer closes any page's popout; a popout closes only its own window.
  // Main renderer, before it disposes the page's guest: keep that guest's history for the popout's.
  ipc.handle('browserPopout:prepareHandoff', (event, pageId: unknown): void => {
    if (!isTrustedUIRenderer(event.sender) || typeof pageId !== 'string') {
      return
    }
    const guest = browserManager.getAuthorizedGuest(pageId, event.sender.id)
    if (guest) {
      captureBrowserPageHistoryForHandoff(pageId, guest)
    }
  })

  ipc.handle('browserPopout:close', (event, pageId: unknown): void => {
    if (isTrustedUIRenderer(event.sender)) {
      if (typeof pageId === 'string') {
        closeBrowserPagePopout(pageId)
      }
      return
    }
    const own = findBrowserPagePopoutByRenderer(event.sender)
    if (own) {
      closeBrowserPagePopout(own.pageId)
    }
  })

  ipc.handle('browserPopout:publishState', (event, snapshot: unknown): void => {
    if (!isTrustedUIRenderer(event.sender) || !isSnapshotShape(snapshot)) {
      return
    }
    const popout = getBrowserPagePopoutWindow(snapshot.pageId)
    if (!popout) {
      return
    }
    lastSnapshotByPageId.set(snapshot.pageId, snapshot)
    popout.webContents.send('browserPopout:state', snapshot)
  })

  // Replay immediately, then ask the main renderer for fresh state.
  ipc.handle('browserPopout:requestState', (event): void => {
    const own = findBrowserPagePopoutByRenderer(event.sender)
    if (!own) {
      return
    }
    const cached = lastSnapshotByPageId.get(own.pageId)
    if (cached) {
      event.sender.send('browserPopout:state', cached)
    }
    getTrustedUIRendererWebContents()?.send('browserPopout:stateRequested', {
      pageId: own.pageId
    })
  })

  ipc.handle('browserPopout:sendIntent', (event, intent: unknown): void => {
    const own = findBrowserPagePopoutByRenderer(event.sender)
    if (!own || !isBrowserPopoutIntent(intent)) {
      return
    }
    // The page id comes from the window, never from the renderer's message.
    getTrustedUIRendererWebContents()?.send('browserPopout:intent', {
      pageId: own.pageId,
      intent
    })
  })
}
