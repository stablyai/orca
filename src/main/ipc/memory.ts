import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import type { MemorySnapshot } from '../../shared/diagnostics/process-stats-types'
import type { Store } from '../persistence/loading-store/store'
import { collectAcceptedMemorySnapshot } from '../memory/collector'
import { countHiddenBrowserPages, readPerfNoticeSignals } from '../perf-notices/perf-notice-signals'

import {
  assertResourceViewVisible,
  isResourceWindowVisible
} from '../window/visibility/resource-view-admission'
import { classifyMemoryAdmission } from '../../shared/diagnostics/resource-view-admission'
import { refreshMemorySnapshotForStatusBar } from '../memory/status-bar-memory-refresh'
import { setResourceViewLease } from '../memory/resource-view-leases'

/**
 * The Orca window whose own WebContents sent this from its current main frame, or null. Electron
 * reports a null sender frame once that frame has navigated or been destroyed, so a delayed message
 * from a retired document is refused, as are subframes and views embedded in the window. Read it
 * again after any wait: the answer can change.
 */
function trustedSenderWindow(event: IpcMainInvokeEvent): BrowserWindow | null {
  const frame = event.senderFrame
  if (!frame || frame !== event.sender.mainFrame) {
    return null
  }
  const window = BrowserWindow.fromWebContents(event.sender)
  return window && !window.isDestroyed() && window.webContents === event.sender ? window : null
}

export function registerMemoryHandlers(store: Store, ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle(
    'memory:getSnapshot',
    // Renderer input: classified before use.
    (event, admission: unknown): Promise<MemorySnapshot> => {
      const kind = classifyMemoryAdmission(admission)
      // A malformed or conflicting flag is refused before routing, so it can never become an operational sweep.
      if (kind === 'invalid') {
        return Promise.reject(new Error('invalid_admission'))
      }
      if (kind === 'status-bar') {
        // Re-derived on every check, before and after waits: trusted sender, focused, shown, not minimized.
        const eligible = (): boolean => {
          const sender = trustedSenderWindow(event)
          return sender !== null && sender.isFocused() && isResourceWindowVisible(sender)
        }
        return refreshMemorySnapshotForStatusBar(store, eligible)
      }
      if (kind === 'resource-view') {
        assertResourceViewVisible(event, { resourceManagerView: true })
      }
      return collectAcceptedMemorySnapshot(store)
    }
  )
  // The panel holds a lease while its Resources view shows, so the status bar starts no sweep then.
  ipc.handle('memory:setResourceViewActive', (event, active: unknown, sequence: unknown) => {
    if (typeof active !== 'boolean') {
      throw new Error('invalid_lease_request')
    }
    if (typeof sequence !== 'number' || !Number.isSafeInteger(sequence) || sequence < 1) {
      throw new Error('invalid_lease_sequence')
    }
    const window = trustedSenderWindow(event)
    if (!window) {
      throw new Error('untrusted_lease_sender')
    }
    // An open needs a shown, unminimized window; the lease then counts only while it stays that way.
    if (active && !isResourceWindowVisible(window)) {
      return false
    }
    const surfaceShown = (): boolean => !window.isDestroyed() && isResourceWindowVisible(window)
    // true only when main applied an open: the panel's confirmation that it owns sampling.
    return setResourceViewLease(event.sender, active, sequence, surfaceShown) && active
  })
  ipc.handle('memory:readPerfNoticeSignals', () => readPerfNoticeSignals(store))
  ipc.handle('memory:countHiddenBrowserPages', (_event, hiddenForMs: unknown) =>
    countHiddenBrowserPages(typeof hiddenForMs === 'number' ? hiddenForMs : 0)
  )
  ipc.handle('memory:resourceWindowVisible', (event) =>
    isResourceWindowVisible(BrowserWindow.fromWebContents(event.sender))
  )
}
