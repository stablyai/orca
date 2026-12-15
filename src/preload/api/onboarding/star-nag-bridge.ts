import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../../api-types'
import type { StarNagAgentValueMomentResult } from './onboarding-api'

export const starNagApi = {
  onShow: (callback: (payload?: { mode?: 'gh' | 'web' }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload?: { mode?: 'gh' | 'web' }): void =>
      callback(payload)
    ipcRenderer.on('star-nag:show', listener)
    return () => ipcRenderer.removeListener('star-nag:show', listener)
  },
  onHide: (callback: () => void): (() => void) => {
    const listener = (): void => callback()
    ipcRenderer.on('star-nag:hide', listener)
    return () => ipcRenderer.removeListener('star-nag:hide', listener)
  },
  dismiss: (): Promise<void> => ipcRenderer.invoke('star-nag:dismiss'),
  later: (): Promise<void> => ipcRenderer.invoke('star-nag:later'),
  complete: (): Promise<void> => ipcRenderer.invoke('star-nag:complete'),
  disable: (): Promise<void> => ipcRenderer.invoke('star-nag:disable'),
  openWeb: (): Promise<void> => ipcRenderer.invoke('star-nag:openWeb'),
  starOrca: (): Promise<boolean> => ipcRenderer.invoke('star-nag:starOrca'),
  forceShow: (): Promise<void> => ipcRenderer.invoke('star-nag:forceShow'),
  onRecorderChanged: (callback: (enabled: boolean) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, enabled: boolean): void =>
      callback(enabled)
    ipcRenderer.on('star-nag:recorderChanged', listener)
    void ipcRenderer.invoke('star-nag:watchRecorder').catch(console.error)
    return () => ipcRenderer.removeListener('star-nag:recorderChanged', listener)
  },
  agentValueMoment: (count: number): Promise<StarNagAgentValueMomentResult> =>
    ipcRenderer.invoke('star-nag:agentValueMoment', count),
  showAgentValueMoment: (): Promise<void> => ipcRenderer.invoke('star-nag:showAgentValueMoment')
} satisfies PreloadApi['starNag']
