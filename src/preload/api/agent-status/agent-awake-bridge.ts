import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type { ComputerAwakeStatus } from '../../../shared/app-lifecycle/computer-awake-mode'
import type { PreloadApi } from '../../api-types'

export const agentAwakeApi = {
  getStatus: (): Promise<ComputerAwakeStatus> => ipcRenderer.invoke('agentAwake:getStatus'),
  needsScreenOn: (): Promise<boolean> => ipcRenderer.invoke('agentAwake:needsScreenOn'),
  onChanged: (callback: (status: ComputerAwakeStatus) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, status: ComputerAwakeStatus): void =>
      callback(status)
    return subscribeToIpc('agentAwake:changed', listener)
  }
} satisfies PreloadApi['agentAwake']
