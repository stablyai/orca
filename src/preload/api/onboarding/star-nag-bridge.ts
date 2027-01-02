import { ORCA_DESKTOP_CORE_OWNER_IS_BACKEND } from '#shared/backend/desktop-core-owner-switch'
import {
  BACKEND_CONNECTION_CHANGED,
  type BackendConnectionStatus
} from '#shared/backend/backend-service-constants'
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
  displayed: (): Promise<void> => ipcRenderer.invoke('star-nag:displayed'),
  dismiss: (): Promise<void> => ipcRenderer.invoke('star-nag:dismiss'),
  later: (): Promise<void> => ipcRenderer.invoke('star-nag:later'),
  complete: (): Promise<void> => ipcRenderer.invoke('star-nag:complete'),
  disable: (): Promise<void> => ipcRenderer.invoke('star-nag:disable'),
  openWeb: (): Promise<void> => ipcRenderer.invoke('star-nag:openWeb'),
  starOrca: async (): Promise<boolean> => {
    try {
      return await ipcRenderer.invoke('star-nag:starOrca')
    } catch (error) {
      // A lost reply may follow a successful PUT. Only the read can be replayed.
      if (
        !ORCA_DESKTOP_CORE_OWNER_IS_BACKEND ||
        !(await ipcRenderer.invoke('gh:checkOrcaStarred'))
      ) {
        throw error
      }
      await ipcRenderer.invoke('star-nag:complete')
      return true
    }
  },
  forceShow: (): Promise<void> => ipcRenderer.invoke('star-nag:forceShow'),
  onRecorderChanged: (callback: (enabled: boolean) => void): (() => void) => {
    const unsubscribe = subscribeToIpc('star-nag:recorderChanged', (_event, enabled: boolean) =>
      callback(enabled)
    )
    const watch = (): void => {
      void ipcRenderer.invoke('star-nag:watchRecorder').catch(console.error)
    }
    watch()
    if (!ORCA_DESKTOP_CORE_OWNER_IS_BACKEND) {
      return unsubscribe
    }
    const off = subscribeToIpc(
      BACKEND_CONNECTION_CHANGED,
      (_event, state: BackendConnectionStatus) => {
        callback(false)
        if (state.connected) {
          watch()
        }
      }
    )
    return () => {
      off()
      unsubscribe()
    }
  },
  agentValueMoment: (count: number): Promise<StarNagAgentValueMomentResult> =>
    ipcRenderer.invoke('star-nag:agentValueMoment', count),
  showAgentValueMoment: (): Promise<'prepare-again' | void> =>
    ipcRenderer.invoke('star-nag:showAgentValueMoment')
} satisfies PreloadApi['starNag']
