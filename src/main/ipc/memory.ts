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
import {
  isConflictingMemoryAdmission,
  isStatusBarMemoryRefresh,
  type ResourceViewAdmission,
  type StatusBarMemoryRefresh
} from '../../shared/diagnostics/resource-view-admission'
import { refreshMemorySnapshotForStatusBar } from '../memory/status-bar-memory-refresh'
import { setResourceViewLease } from '../memory/resource-view-leases'

export function registerMemoryHandlers(store: Store, ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle(
    'memory:getSnapshot',
    (
      event,
      admission?: ResourceViewAdmission | StatusBarMemoryRefresh
    ): Promise<MemorySnapshot> => {
      if (isConflictingMemoryAdmission(admission)) {
        throw new Error('invalid_admission')
      }
      if (isStatusBarMemoryRefresh(admission)) {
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
      assertResourceViewVisible(event, admission)
      return collectAcceptedMemorySnapshot(store)
    }
  )
  // The panel holds a lease while its Resources view shows, so the status bar starts no sweep then.
  ipc.handle('memory:setResourceViewActive', (event, active: unknown) => {
    setResourceViewLease(event.sender, active === true)
  })
  ipc.handle('memory:readPerfNoticeSignals', () => readPerfNoticeSignals(store))
  ipc.handle('memory:countHiddenBrowserPages', (_event, hiddenForMs: unknown) =>
    countHiddenBrowserPages(typeof hiddenForMs === 'number' ? hiddenForMs : 0)
  )
  ipc.handle('memory:resourceWindowVisible', (event) =>
    isResourceWindowVisible(BrowserWindow.fromWebContents(event.sender))
  )
}
