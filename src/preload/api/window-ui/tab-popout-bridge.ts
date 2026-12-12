import { ipcRenderer } from 'electron'
import type { TabPopoutTarget } from '../../../shared/app-lifecycle/windows/tab-popout-types'

export type TabPopoutApi = {
  open: (target: TabPopoutTarget) => Promise<boolean>
  dock: (tabId: string) => Promise<boolean>
  list: () => Promise<string[]>
  onOpened?: (callback: (tabId: string) => void) => () => void
  onDocked: (callback: (tabId: string) => void) => () => void
}

export const tabPopoutApi: TabPopoutApi = {
  open: (target): Promise<boolean> => ipcRenderer.invoke('tabPopout:open', target),
  dock: (tabId): Promise<boolean> => ipcRenderer.invoke('tabPopout:dock', tabId),
  list: (): Promise<string[]> => ipcRenderer.invoke('tabPopout:list'),
  onOpened: (callback): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, tabId: string): void => callback(tabId)
    ipcRenderer.on('tabPopout:opened', listener)
    return () => ipcRenderer.removeListener('tabPopout:opened', listener)
  },
  onDocked: (callback): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, tabId: string): void => callback(tabId)
    ipcRenderer.on('tabPopout:docked', listener)
    return () => ipcRenderer.removeListener('tabPopout:docked', listener)
  }
}
