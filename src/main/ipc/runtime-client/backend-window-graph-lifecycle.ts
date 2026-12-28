import { BrowserWindow } from 'electron'
import { BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD } from '../../../shared/backend/backend-control-lane'
import {
  BACKEND_WINDOW_GRAPH_LIFECYCLE_NOTIFY_CHANNEL,
  type BackendWindowGraphLifecycleEvent
} from '../../../shared/backend/backend-window-graph-ipc-channels'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import { mainProcessState } from '../../startup/main-process-state'
import { shouldQuitWhenAllWindowsClosed } from '../../startup/quit/window-all-closed-quit-policy'
import {
  fullAppWindows,
  onAppWindowsChanged,
  type AppWindowEntry
} from '../../window/app-window-registry'
import { freezeWindowOwnershipForQuit } from '../../window/ownership/window-ownership-quit'
import { registerRendererDocumentNavigation } from '../../window/security/renderer-document-navigation'
import type { BackendRuntimeControlClient } from './backend-runtime-forwarding'

function hasNoOtherOpenBrowserWindows(closingWindow: BrowserWindow): boolean {
  if (typeof BrowserWindow?.getAllWindows !== 'function') {
    return false
  }
  return BrowserWindow.getAllWindows().every(
    (candidate) => candidate === closingWindow || candidate.isDestroyed()
  )
}

type WatchedWindow = {
  readonly windowId: number
  readonly isMain: boolean
  openReloadToken: number | null
  dispose: () => void
}

/** Relays full-window attach, reload start/cancel, crash, and close lifecycle to the backend graph. */
export function installBackendWindowGraphLifecycle(
  backend: BackendRuntimeControlClient,
  onReloadStarted?: () => void
) {
  const watchedByWindowId = new Map<number, WatchedWindow>()
  const windowIdByWebContentsId = new Map<number, number>()
  let connected = false
  let nextReloadToken = 0

  const send = (event: BackendWindowGraphLifecycleEvent): void => {
    if (!connected) {
      return
    }
    void backend
      .callRuntimeControl(BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD, {
        channel: BACKEND_WINDOW_GRAPH_LIFECYCLE_NOTIFY_CHANNEL,
        senderId: 0,
        args: [event]
      })
      .catch(() => {})
  }

  const watch = (entry: AppWindowEntry): void => {
    if (entry.trust !== 'full') {
      return
    }
    const windowId = typeof entry.window.id === 'number' ? entry.window.id : 0
    if (windowId <= 0 || watchedByWindowId.has(windowId)) {
      return
    }
    const isMain = entry.windowKey === MAIN_WINDOW_KEY
    const contents = entry.window.webContents
    const watched: WatchedWindow = { windowId, isMain, openReloadToken: null, dispose: () => {} }
    const disposeNav =
      typeof contents.getURL === 'function' &&
      typeof contents.isLoadingMainFrame === 'function' &&
      typeof contents.on === 'function'
        ? registerRendererDocumentNavigation(contents, () => {
            const reloadToken = ++nextReloadToken
            watched.openReloadToken = reloadToken
            onReloadStarted?.()
            send({ op: 'reloadStarted', windowId, isMain, reloadToken })
            return () => {
              if (watched.openReloadToken === reloadToken) {
                watched.openReloadToken = null
              }
              send({ op: 'reloadCancelled', windowId, isMain, reloadToken })
            }
          })
        : () => {}
    const onLoadFinished = (): void => {
      watched.openReloadToken = null
      send({ op: 'loadFinished', windowId, isMain })
    }
    const onRendererGone = (): void => {
      watched.openReloadToken = null
      send({ op: 'rendererFailed', windowId, isMain, reason: 'renderer-process-gone' })
    }
    if (typeof contents.on === 'function') {
      contents.on('did-finish-load', onLoadFinished)
      contents.on('render-process-gone', onRendererGone)
    }
    watched.dispose = (): void => {
      watched.openReloadToken = null
      disposeNav()
      const off = (contents.off ?? contents.removeListener)?.bind(contents)
      off?.('did-finish-load', onLoadFinished)
      off?.('render-process-gone', onRendererGone)
    }
    watchedByWindowId.set(windowId, watched)
    windowIdByWebContentsId.set(entry.webContentsId, windowId)
    send({ op: 'windowAttached', windowId, isMain })
  }

  const unwatch = (windowId: number, closingWindow?: BrowserWindow): void => {
    const watched = watchedByWindowId.get(windowId)
    if (!watched) {
      return
    }
    watchedByWindowId.delete(windowId)
    watched.dispose()
    if (
      watchedByWindowId.size === 0 &&
      closingWindow &&
      shouldQuitWhenAllWindowsClosed({
        platform: process.platform,
        isQuitting: mainProcessState.isQuitting,
        isServeMode: mainProcessState.isServeMode,
        hasOpenedMainWindow: mainProcessState.hasOpenedMainWindow
      }) &&
      hasNoOtherOpenBrowserWindows(closingWindow)
    ) {
      // Freeze the backend before windowClosed so a last-window quit keeps watched runs open.
      freezeWindowOwnershipForQuit()
    }
    send({ op: 'windowClosed', windowId, isMain: watched.isMain })
  }

  // Sequence main first so headless promotion binds the main window before secondaries.
  const initialWindows = fullAppWindows()
  for (const entry of initialWindows) {
    if (entry.windowKey === MAIN_WINDOW_KEY) {
      watch(entry)
    }
  }
  for (const entry of initialWindows) {
    if (entry.windowKey !== MAIN_WINDOW_KEY) {
      watch(entry)
    }
  }

  const unsubscribe = onAppWindowsChanged(({ type, entry }) => {
    if (entry.trust !== 'full') {
      return
    }
    if (type === 'registered') {
      watch(entry)
      return
    }
    const windowId = windowIdByWebContentsId.get(entry.webContentsId)
    if (windowId !== undefined) {
      windowIdByWebContentsId.delete(entry.webContentsId)
      unwatch(windowId, entry.window)
    }
  })

  return {
    isLoading: (id: number): boolean => watchedByWindowId.get(id)?.openReloadToken != null,
    connectionChanged(next: boolean): void {
      connected = next
      if (!next) {
        return
      }
      for (const watched of watchedByWindowId.values()) {
        if (watched.isMain) {
          send({ op: 'windowAttached', windowId: watched.windowId, isMain: true })
        }
      }
      for (const watched of watchedByWindowId.values()) {
        if (!watched.isMain) {
          send({ op: 'windowAttached', windowId: watched.windowId, isMain: false })
        }
      }
      for (const watched of watchedByWindowId.values()) {
        if (watched.openReloadToken !== null) {
          send({
            op: 'reloadStarted',
            windowId: watched.windowId,
            isMain: watched.isMain,
            reloadToken: watched.openReloadToken
          })
        }
      }
    },
    dispose(): void {
      connected = false
      unsubscribe()
      for (const watched of watchedByWindowId.values()) {
        watched.dispose()
      }
      watchedByWindowId.clear()
      windowIdByWebContentsId.clear()
    }
  }
}
