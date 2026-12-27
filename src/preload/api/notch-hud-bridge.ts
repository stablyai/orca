import { ipcRenderer } from 'electron'
import { subscribeToIpc } from './subscribe-to-ipc'
import type { PreloadApi } from '../api-types'
import type { NotchHudAction, NotchHudState } from '#shared/notch-hud/notch-hud-types'

export const notchHudApi = {
  publish: (state: NotchHudState): void => {
    ipcRenderer.send('notchHud:publish', state)
  },
  onAction: (callback: (action: NotchHudAction) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, action: NotchHudAction): void =>
      callback(action)
    return subscribeToIpc('notchHud:action', listener)
  }
} satisfies PreloadApi['notchHud']
