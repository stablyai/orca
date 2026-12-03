import type { BrowserWindow } from 'electron'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { PtyRendererDelivery } from '../ipc/pty/session'
import { fullAppWindows, onAppWindowsChanged } from './app-window-registry'
import { createRuntimeRendererNotificationSender } from './renderer-relays/runtime-renderer-notification-sender'
import { registerRendererDocumentNavigation } from './security/renderer-document-navigation'

export type TrackedRuntimeWindow = {
  window: BrowserWindow
  notifications: ReturnType<typeof createRuntimeRendererNotificationSender>
}

export type RuntimeTrackedWindowSet = {
  readonly main: TrackedRuntimeWindow
  windowById: (id: number) => BrowserWindow | null
  fallbackFullWindow: () => BrowserWindow | null
  sendToDeliveryWindow: (target: PtyRendererDelivery, channel: string, payload: unknown) => boolean
  removeMainWindow: () => void
  disposeSubscription: () => void
}

/** Tracks the main window and every registered full app window with per-window reload/close hooks. */
export function createRuntimeTrackedWindowSet(args: {
  mainWindow: BrowserWindow
  runtime: OrcaRuntimeService
  isActive: () => boolean
  onAllClosed: () => void
}): RuntimeTrackedWindowSet {
  const { mainWindow, runtime, isActive, onAllClosed } = args
  const trackedById = new Map<number, TrackedRuntimeWindow>()
  const trackedByWebContents = new WeakMap<object, TrackedRuntimeWindow>()

  const notifyIfEmpty = (): void => {
    if (trackedById.size > 0 || !isActive()) {
      return
    }
    unsubscribe()
    onAllClosed()
  }

  const trackFullWindow = (window: BrowserWindow, isMain: boolean): TrackedRuntimeWindow => {
    const existing = trackedById.get(window.id)
    if (existing) {
      return existing
    }
    runtime.attachWindow(window.id)
    const contents = window.webContents
    const notifications = createRuntimeRendererNotificationSender({
      isWindowDestroyed: () => window.isDestroyed(),
      webContents: contents,
      onFailure: (reason) => runtime.markGraphReloadFailed(window.id, reason)
    })
    const tracked: TrackedRuntimeWindow = { window, notifications }
    trackedById.set(window.id, tracked)
    trackedByWebContents.set(contents, tracked)

    if (!isMain) {
      registerRendererDocumentNavigation(contents, () => {
        notifications.onMainFrameReloadStarted()
        const fence = runtime.markRendererReloading(window.id)
        return () => {
          if (fence && runtime.markRendererReloadCancelled(window.id, fence)) {
            notifications.onMainFrameReloadCancelled()
          }
        }
      })
      contents.on('did-finish-load', () => notifications.onMainFrameLoadFinished())
      contents.on('render-process-gone', () => notifications.onRendererProcessGone())
      window.on('closed', () => {
        trackedById.delete(window.id)
        notifications.close()
        runtime.markGraphUnavailable(window.id)
        notifyIfEmpty()
      })
    }
    return tracked
  }

  const main = trackFullWindow(mainWindow, true)
  for (const entry of fullAppWindows()) {
    if (entry.window.id !== mainWindow.id) {
      trackFullWindow(entry.window, false)
    }
  }
  const unsubscribe = onAppWindowsChanged((change) => {
    if (!isActive()) {
      unsubscribe()
      return
    }
    if (change.type === 'registered' && change.entry.trust === 'full') {
      trackFullWindow(change.entry.window, false)
    }
  })

  return {
    main,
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
    removeMainWindow: () => {
      trackedById.delete(mainWindow.id)
      notifyIfEmpty()
    },
    disposeSubscription: () => {
      unsubscribe()
    }
  }
}
