import type { ContextBridge, IpcRenderer } from 'electron'
import {
  COMPUTER_OVERLAY_ACTION_CHANNEL,
  COMPUTER_OVERLAY_STATE_CHANNEL,
  type ComputerOverlayAction,
  type ComputerOverlayApi,
  type ComputerOverlayState
} from '#shared/computer/computer-overlay-types'

// Raw require keeps the sandboxed preload standalone in the CJS build.
const electron: {
  contextBridge: ContextBridge
  ipcRenderer: Pick<IpcRenderer, 'send' | 'on' | 'off'>
} = require('electron')
const { contextBridge, ipcRenderer } = electron

const api: ComputerOverlayApi = {
  onState(listener) {
    const handler = (_event: unknown, state: ComputerOverlayState): void => listener(state)
    ipcRenderer.on(COMPUTER_OVERLAY_STATE_CHANNEL, handler)
    // Why: main sends the current state only once the page says it is listening.
    ipcRenderer.send(COMPUTER_OVERLAY_ACTION_CHANNEL, { type: 'ready' })
    return () => ipcRenderer.off(COMPUTER_OVERLAY_STATE_CHANNEL, handler)
  },
  send(action: ComputerOverlayAction) {
    ipcRenderer.send(COMPUTER_OVERLAY_ACTION_CHANNEL, action)
  }
}

contextBridge.exposeInMainWorld('computerOverlay', api)
