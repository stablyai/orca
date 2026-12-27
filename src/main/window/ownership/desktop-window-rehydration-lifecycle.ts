import type { RuntimeRehydrationBarrier } from '../../runtime/window-ownership/runtime-rehydration-barrier'
import {
  isFullAppWindowKind,
  fullAppWindows,
  onAppWindowsChanged,
  type AppWindowEntry
} from '../app-window-registry'

/**
 * Clear any pending runtime rehydration barrier when a full window reloads, crashes, or closes,
 * so a reload during an active barrier never leaves writes or shutdown checkpoints stuck.
 */
export function installDesktopWindowRehydrationLifecycle(
  barrier: Pick<RuntimeRehydrationBarrier, 'clearWindow'>
): { dispose(): void } {
  const detachByWebContentsId = new Map<number, () => void>()

  const attach = (entry: AppWindowEntry): void => {
    if (!isFullAppWindowKind(entry.kind) || detachByWebContentsId.has(entry.webContentsId)) {
      return
    }
    const contents = entry.window.webContents
    if (!contents || typeof contents.on !== 'function') {
      return
    }
    // If the window already finished its initial load before attaching, the next dom-ready is a reload.
    let hasLoadedOnce =
      typeof contents.isLoadingMainFrame === 'function'
        ? !contents.isLoadingMainFrame()
        : typeof contents.isLoading === 'function'
          ? !contents.isLoading()
          : false

    const onDomReady = (): void => {
      if (!hasLoadedOnce) {
        hasLoadedOnce = true
        return
      }
      barrier.clearWindow(entry.windowKey, 'renderer-reload')
    }
    const onProcessGone = (): void => {
      hasLoadedOnce = false
      barrier.clearWindow(entry.windowKey, 'render-process-gone')
    }

    contents.on('dom-ready', onDomReady)
    contents.on('render-process-gone', onProcessGone)

    detachByWebContentsId.set(entry.webContentsId, () => {
      if (typeof contents.off === 'function') {
        contents.off('dom-ready', onDomReady)
        contents.off('render-process-gone', onProcessGone)
      }
    })
  }

  const detach = (entry: AppWindowEntry): void => {
    const cleanup = detachByWebContentsId.get(entry.webContentsId)
    if (cleanup) {
      detachByWebContentsId.delete(entry.webContentsId)
      cleanup()
    }
  }

  for (const entry of fullAppWindows()) {
    attach(entry)
  }

  const unsubscribe = onAppWindowsChanged((event) => {
    if (event.type === 'registered') {
      attach(event.entry)
      return
    }
    detach(event.entry)
    if (isFullAppWindowKind(event.entry.kind)) {
      barrier.clearWindow(event.entry.windowKey, 'window-unregistered')
    }
  })

  return {
    dispose: () => {
      unsubscribe()
      for (const cleanup of detachByWebContentsId.values()) {
        cleanup()
      }
      detachByWebContentsId.clear()
    }
  }
}
