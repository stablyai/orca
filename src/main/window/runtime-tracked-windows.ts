import { app, ipcMain, type BrowserWindow } from 'electron'
import { getLoadedBrowserHub } from '../browser/hub/browser-hub-loader'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { PtyRendererDelivery } from '../runtime/terminal/pty/pty-host-bindings'
import { focusExistingMainWindow } from './activation/focus-existing-window'
import {
  appWindowByKey,
  fullAppWindows,
  fullTrustAppWindows,
  isFullAppWindowKind,
  onAppWindowsChanged,
  windowOfSender
} from './app-window-registry'
import { createRuntimeRendererNotificationSender } from './renderer-relays/runtime-renderer-notification-sender'
import type { RuntimeNotifierWindowsPort } from './runtime-notifier/runtime-notifier-targets'
import { registerRendererDocumentNavigation } from './security/renderer-document-navigation'

export type TrackedRuntimeWindow = {
  window: BrowserWindow
  notifications: ReturnType<typeof createRuntimeRendererNotificationSender>
}

export type RuntimeTrackedWindowSet = {
  bindMainWindow: (
    mainWindow: BrowserWindow,
    callbacks: { isActive: () => boolean; onAllClosed: () => void }
  ) => TrackedRuntimeWindow
  windowById: (id: number) => BrowserWindow | null
  fallbackFullWindow: () => BrowserWindow | null
  sendToDeliveryWindow: (target: PtyRendererDelivery, channel: string, payload: unknown) => boolean
  removeMainWindow: (windowId: number) => void
  /** Track open full windows with no main, e.g. a pop-out opened after every window closed. */
  bindWithoutMainWindow: (callbacks: { isActive: () => boolean; onAllClosed: () => void }) => void
}

const trackedWindowSetsByRuntime = new WeakMap<OrcaRuntimeService, RuntimeTrackedWindowSet>()

/**
 * Returns the single per-runtime tracked full-window set so re-creating the main window
 * (e.g. macOS activate while pop-outs stay open) never re-attaches listeners to surviving windows.
 */
export function getRuntimeTrackedWindowSet(runtime: OrcaRuntimeService): RuntimeTrackedWindowSet {
  const existing = trackedWindowSetsByRuntime.get(runtime)
  if (existing) {
    return existing
  }
  const trackedById = new Map<number, TrackedRuntimeWindow>()
  const trackedByWebContents = new WeakMap<object, TrackedRuntimeWindow>()
  let isActive: () => boolean = () => false
  let onAllClosed: () => void = () => {}
  let unsubscribeRegistry: (() => void) | null = null

  const notifyIfEmpty = (): void => {
    if (trackedById.size > 0 || !isActive()) {
      return
    }
    unsubscribeRegistry?.()
    unsubscribeRegistry = null
    onAllClosed()
  }

  const trackFullWindow = (window: BrowserWindow, isMain: boolean): TrackedRuntimeWindow => {
    const already = trackedById.get(window.id)
    if (already) {
      return already
    }
    const { graph } = runtime.parts
    const { graphLifecycle } = graph
    graph.attachWindow(window.id)
    const contents = window.webContents
    const notifications = createRuntimeRendererNotificationSender({
      isWindowDestroyed: () => window.isDestroyed(),
      webContents: contents,
      onFailure: (reason) => graphLifecycle.markGraphReloadFailed(window.id, reason)
    })
    const tracked: TrackedRuntimeWindow = { window, notifications }
    trackedById.set(window.id, tracked)
    trackedByWebContents.set(contents, tracked)

    if (!isMain) {
      registerRendererDocumentNavigation(contents, () => {
        notifications.onMainFrameReloadStarted()
        const fence = graphLifecycle.markRendererReloading(window.id)
        return () => {
          if (fence && graphLifecycle.markRendererReloadCancelled(window.id, fence)) {
            notifications.onMainFrameReloadCancelled()
          }
        }
      })
      contents.on('did-finish-load', () => notifications.onMainFrameLoadFinished())
      contents.on('render-process-gone', () => notifications.onRendererProcessGone())
      window.on('closed', () => {
        trackedById.delete(window.id)
        notifications.close()
        graphLifecycle.markGraphUnavailable(window.id)
        notifyIfEmpty()
      })
    }
    return tracked
  }

  const setCallbacks = (callbacks: { isActive: () => boolean; onAllClosed: () => void }): void => {
    isActive = callbacks.isActive
    onAllClosed = callbacks.onAllClosed
  }

  const trackOtherFullWindows = (mainWindowId: number | null): void => {
    for (const entry of fullAppWindows()) {
      if (entry.window.id !== mainWindowId) {
        trackFullWindow(entry.window, false)
      }
    }
    unsubscribeRegistry?.()
    unsubscribeRegistry = onAppWindowsChanged((change) => {
      if (!isActive()) {
        unsubscribeRegistry?.()
        unsubscribeRegistry = null
        return
      }
      if (change.type === 'registered' && isFullAppWindowKind(change.entry.kind)) {
        trackFullWindow(change.entry.window, false)
      }
    })
  }

  const tracker: RuntimeTrackedWindowSet = {
    bindMainWindow: (mainWindow, callbacks) => {
      setCallbacks(callbacks)
      const main = trackFullWindow(mainWindow, true)
      trackOtherFullWindows(mainWindow.id)
      return main
    },
    bindWithoutMainWindow: (callbacks) => {
      setCallbacks(callbacks)
      trackOtherFullWindows(null)
    },
    windowById: (id) => trackedById.get(id)?.window ?? null,
    fallbackFullWindow: () => {
      for (const candidate of trackedById.values()) {
        if (!candidate.window.isDestroyed() && !candidate.window.webContents.isDestroyed()) {
          return candidate.window
        }
      }
      return null
    },
    sendToDeliveryWindow: (target, channel, payload) => {
      const tracked = trackedByWebContents.get(target.webContents)
      if (tracked) {
        return tracked.notifications.send(channel, payload)
      }
      if (target.isDestroyed() || target.webContents.isDestroyed()) {
        return false
      }
      try {
        target.webContents.send(channel, payload)
        return true
      } catch {
        return false
      }
    },
    removeMainWindow: (windowId) => {
      trackedById.delete(windowId)
      notifyIfEmpty()
    }
  }
  trackedWindowSetsByRuntime.set(runtime, tracker)
  return tracker
}

/** Electron-backed window port for normal mode's process runtime notifier. */
export function createElectronRuntimeNotifierWindows(
  trackedWindows: RuntimeTrackedWindowSet
): RuntimeNotifierWindowsPort {
  return {
    replySource: ipcMain,
    windowByKey: (windowKey) => appWindowByKey(windowKey)?.window ?? null,
    windowById: trackedWindows.windowById,
    fallbackFullWindow: trackedWindows.fallbackFullWindow,
    sendToWindow: (window, channel, payload) =>
      trackedWindows.sendToDeliveryWindow(window, channel, payload),
    sendToAllFull: (channel, payload) => {
      let sent = 0
      for (const entry of fullTrustAppWindows()) {
        if (trackedWindows.sendToDeliveryWindow(entry.window, channel, payload)) {
          sent += 1
        }
      }
      return sent > 0
    },
    raiseWindow: (window) => {
      if (window.isDestroyed() || window.webContents.isDestroyed()) {
        return
      }
      const browserWindow = windowOfSender(window.webContents)?.window ?? null
      if (!browserWindow) {
        return
      }
      focusExistingMainWindow({
        app,
        getWindow: () => browserWindow,
        // Reveal only the answering window; never construct a replacement.
        canOpenWindow: () => false,
        openWindow: () => browserWindow
      })
    },
    worktreeIdForBrowserPage: (browserPageId) =>
      getLoadedBrowserHub()?.browserManager.getWorktreeIdForTab(browserPageId)
  }
}
