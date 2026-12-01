import { BrowserWindow, ipcMain } from 'electron'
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
        // Only an Orca window, and only while it is focused, shown and not minimized; read again after waits.
        const sender = BrowserWindow.fromWebContents(event.sender)
        // isResourceWindowVisible covers shown and unminimized; focus is checked separately.
        const eligible = (): boolean =>
          sender !== null &&
          !sender.isDestroyed() &&
          sender.isFocused() &&
          isResourceWindowVisible(sender)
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
    if (typeof sequence !== 'number' || !Number.isSafeInteger(sequence)) {
      throw new Error('invalid_lease_sequence')
    }
    // true only when main applied an open: the panel's confirmation that it owns sampling.
    return setResourceViewLease(event.sender, active === true, sequence) && active === true
  })
  ipc.handle('memory:readPerfNoticeSignals', () => readPerfNoticeSignals(store))
  ipc.handle('memory:countHiddenBrowserPages', (_event, hiddenForMs: unknown) =>
    countHiddenBrowserPages(typeof hiddenForMs === 'number' ? hiddenForMs : 0)
  )
  ipc.handle('memory:resourceWindowVisible', (event) =>
    isResourceWindowVisible(BrowserWindow.fromWebContents(event.sender))
  )
}
