import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type { PreloadApi } from '../../api-types'
import type { StarNagAgentValueMomentResult } from './onboarding-api'

export const starNagApi = {
  onShow: (callback: (payload?: { mode?: 'gh' | 'web' }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload?: { mode?: 'gh' | 'web' }): void =>
      callback(payload)
    return subscribeToIpc('star-nag:show', listener)
  },
  onHide: (callback: () => void): (() => void) => {
    const listener = (): void => callback()
    return subscribeToIpc('star-nag:hide', listener)
  },
  dismiss: (): Promise<void> => ipcRenderer.invoke('star-nag:dismiss'),
  later: (): Promise<void> => ipcRenderer.invoke('star-nag:later'),
  complete: (): Promise<void> => ipcRenderer.invoke('star-nag:complete'),
  disable: (): Promise<void> => ipcRenderer.invoke('star-nag:disable'),
  openWeb: (): Promise<void> => ipcRenderer.invoke('star-nag:openWeb'),
  starOrca: (): Promise<boolean> => ipcRenderer.invoke('star-nag:starOrca'),
  forceShow: (): Promise<void> => ipcRenderer.invoke('star-nag:forceShow'),
  onRecorderChanged: (callback: (enabled: boolean) => void): (() => void) => {
    const unsubscribe = subscribeToIpc('star-nag:recorderChanged', (_event, enabled: boolean) =>
      callback(enabled)
    )
    void ipcRenderer.invoke('star-nag:watchRecorder').catch(console.error)
    return unsubscribe
  },
  agentValueMoment: (count: number): Promise<StarNagAgentValueMomentResult> =>
    ipcRenderer.invoke('star-nag:agentValueMoment', count),
  showAgentValueMoment: (): Promise<void> => ipcRenderer.invoke('star-nag:showAgentValueMoment')
} satisfies PreloadApi['starNag']
