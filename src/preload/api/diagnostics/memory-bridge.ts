import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type {
  LocalSystemUsage,
  MemorySnapshot
} from '../../../shared/diagnostics/process-stats-types'
import type { PreloadApi } from '../../api-types'
import type { PerfNoticeSignals } from '../../../shared/diagnostics/perf-notice-signals'

import type { ResourceViewAdmission } from '../../../shared/diagnostics/resource-view-admission'

export const memoryApi = {
  readLocalSystemUsage: (): Promise<LocalSystemUsage | null> =>
    ipcRenderer.invoke('memory:readLocalSystemUsage'),
  getSnapshot: (admission?: ResourceViewAdmission): Promise<MemorySnapshot | null> =>
    ipcRenderer.invoke('memory:getSnapshot', admission),
  readPerfNoticeSignals: (): Promise<PerfNoticeSignals> =>
    ipcRenderer.invoke('memory:readPerfNoticeSignals'),
  countHiddenBrowserPages: (hiddenForMs: number): Promise<number> =>
    ipcRenderer.invoke('memory:countHiddenBrowserPages', hiddenForMs),
  resourceWindowVisible: (): Promise<boolean> => ipcRenderer.invoke('memory:resourceWindowVisible'),
  onResourceWindowVisibility: (callback: (visible: boolean) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, visible: boolean): void =>
      callback(visible)
    return subscribeToIpc('memory:resourceWindowVisibility', listener)
  }
} satisfies PreloadApi['memory']
