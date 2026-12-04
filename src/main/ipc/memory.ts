import { BrowserWindow, ipcMain, type WebContents } from 'electron'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import type { MemorySnapshot } from '../../shared/diagnostics/process-stats-types'
import type { Store } from '../persistence/loading-store/store'
import { collectMemorySnapshot } from '../memory/collector'
import { countHiddenBrowserPages, readPerfNoticeSignals } from '../perf-notices/perf-notice-signals'
import {
  readCodexHistoryForNotice,
  releaseCodexHistoryNoticeReading
} from '../perf-notices/codex-history-size'

import {
  assertResourceViewVisible,
  isResourceWindowVisible
} from '../window/visibility/resource-view-admission'
import type { ResourceViewAdmission } from '../../shared/diagnostics/resource-view-admission'

// Windows whose page retirement already releases their notice reading, so each adds listeners once.
const codexHistoryReaders = new Set<number>()

/** A reload, crash or close ends the page that was waiting, so its reading is released. */
function releaseCodexHistoryWithPage(sender: WebContents): void {
  const { id } = sender
  if (codexHistoryReaders.has(id)) {
    return
  }
  codexHistoryReaders.add(id)
  const release = (): void => releaseCodexHistoryNoticeReading(id)
  sender.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) {
      release()
    }
  })
  sender.on('render-process-gone', release)
  sender.once('destroyed', () => {
    codexHistoryReaders.delete(id)
    release()
  })
}

export function registerMemoryHandlers(store: Store, ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle(
    'memory:getSnapshot',
    (event, admission?: ResourceViewAdmission): Promise<MemorySnapshot | null> => {
      assertResourceViewVisible(event, admission)
      return admission?.resourceManagerView
        ? collectMemorySnapshot(store).catch(() => null)
        : collectMemorySnapshot(store)
    }
  )
  ipc.handle('memory:readPerfNoticeSignals', () => readPerfNoticeSignals(store))
  ipc.handle('memory:readCodexHistory', (event) => {
    releaseCodexHistoryWithPage(event.sender)
    return readCodexHistoryForNotice(store, event.sender.id)
  })
  ipc.handle('memory:releaseCodexHistory', (event) =>
    releaseCodexHistoryNoticeReading(event.sender.id)
  )
  ipc.handle('memory:countHiddenBrowserPages', (_event, hiddenForMs: unknown) =>
    countHiddenBrowserPages(typeof hiddenForMs === 'number' ? hiddenForMs : 0)
  )
  ipc.handle('memory:resourceWindowVisible', (event) =>
    isResourceWindowVisible(BrowserWindow.fromWebContents(event.sender))
  )
}
