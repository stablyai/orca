import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type { MemorySnapshot } from '../../../shared/diagnostics/process-stats-types'
import type { PreloadApi } from '../../api-types'
import type {
  PerfNoticeSignalRequest,
  PerfNoticeSignals
} from '../../../shared/diagnostics/perf-notice-signals'

import type { ResourceViewAdmission } from '../../../shared/diagnostics/resource-view-admission'

export const memoryApi = {
  getSnapshot: (admission?: ResourceViewAdmission): Promise<MemorySnapshot | null> =>
    ipcRenderer.invoke('memory:getSnapshot', admission),
  readPerfNoticeSignals: (request?: PerfNoticeSignalRequest): Promise<PerfNoticeSignals> =>
    ipcRenderer.invoke('memory:readPerfNoticeSignals', request),
  countHiddenBrowserPages: (hiddenForMs: number): Promise<number> =>
    ipcRenderer.invoke('memory:countHiddenBrowserPages', hiddenForMs),
  resourceWindowVisible: (): Promise<boolean> => ipcRenderer.invoke('memory:resourceWindowVisible'),
  onResourceWindowVisibility: (callback: (visible: boolean) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, visible: boolean): void =>
      callback(visible)
    return subscribeToIpc('memory:resourceWindowVisibility', listener)
  }
} satisfies PreloadApi['memory']
