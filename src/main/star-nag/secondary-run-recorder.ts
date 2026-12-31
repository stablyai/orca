import { BrowserWindow } from 'electron'
import type { StarNagWindows } from './service'
import {
  fullAppWindows,
  isAppWindowRendererCrashed,
  mainWindow,
  onAppWindowsChanged,
  type AppWindowEntry
} from '../window/app-window-registry'

export function secondaryRunRecorder(): AppWindowEntry | undefined {
  const primary = mainWindow()
  const windows = fullAppWindows()
  // A crashed primary stays registered until its renderer recovers.
  if (primary) {
    const entry = windows.find((candidate) => candidate.webContentsId === primary.webContents.id)
    if (!entry || !isAppWindowRendererCrashed(entry)) {
      return undefined
    }
  }
  return windows.find((entry) => entry.kind !== 'main' && !isAppWindowRendererCrashed(entry))
}

function notify(entry: AppWindowEntry | undefined, enabled: boolean): void {
  if (
    entry &&
    !entry.window.isDestroyed() &&
    !entry.window.webContents.isDestroyed() &&
    !isAppWindowRendererCrashed(entry)
  ) {
    entry.window.webContents.send('star-nag:recorderChanged', enabled)
  }
}

/** Only the elected fallback subscribes to completions. Re-elect on window or renderer changes. */
export function watchSecondaryRunRecorder(onNoSecondaries: () => void): () => void {
  let recorder = secondaryRunRecorder()
  const refresh = (): void => {
    const next = secondaryRunRecorder()
    if (next !== recorder) {
      notify(recorder, false)
      recorder = next
      notify(next, true)
    }
  }
  const attach = (entry: AppWindowEntry): void => {
    entry.window.webContents.on('render-process-gone', refresh)
    entry.window.webContents.on('did-finish-load', refresh)
  }
  const detach = (entry: AppWindowEntry): void => {
    if (entry.window.isDestroyed()) {
      return
    }
    entry.window.webContents.off('render-process-gone', refresh)
    entry.window.webContents.off('did-finish-load', refresh)
  }
  for (const entry of fullAppWindows()) {
    attach(entry)
  }
  const unsubscribe = onAppWindowsChanged(({ type, entry }) => {
    if (entry.trust !== 'full') {
      return
    }
    if (type === 'registered') {
      attach(entry)
    } else {
      detach(entry)
      if (entry.kind !== 'main' && !fullAppWindows().some((win) => win.kind !== 'main')) {
        onNoSecondaries()
        return
      }
    }
    refresh()
  })
  return () => {
    unsubscribe()
    for (const entry of fullAppWindows()) {
      detach(entry)
    }
    notify(recorder, false)
  }
}

export const desktopStarNagWindows: StarNagWindows = {
  primaryId: () => mainWindow()?.webContents.id,
  show(mode) {
    const win = mainWindow()
    if (!win || win.isDestroyed()) {
      return false
    }
    win.webContents.send('star-nag:show', { mode })
    return true
  },
  hide() {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send('star-nag:hide')
      }
    }
  },
  recorderId: () => secondaryRunRecorder()?.webContentsId,
  watchRecorder: watchSecondaryRunRecorder
}
