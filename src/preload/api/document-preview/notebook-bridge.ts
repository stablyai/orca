import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type { PreloadApi } from '../../api-types'
import type { KernelFrameEvent } from '../../../shared/editor/notebooks/notebook-kernel-types'
import { ORCA_DESKTOP_CORE_OWNER_IS_BACKEND } from '../../../shared/backend/desktop-core-owner-switch'
import {
  BACKEND_CONNECTION_CHANGED,
  type BackendConnectionStatus
} from '../../../shared/backend/backend-service-constants'

export const notebookApi = {
  listPythonEnvironments: (args) => ipcRenderer.invoke('notebook:listPythonEnvironments', args),
  describePython: (args) => ipcRenderer.invoke('notebook:describePython', args),
  startKernel: (args) => ipcRenderer.invoke('notebook:startKernel', args),
  installIpykernel: (args) => ipcRenderer.invoke('notebook:installIpykernel', args),
  createVenv: (args) => ipcRenderer.invoke('notebook:createVenv', args),
  execute: (args) => ipcRenderer.invoke('notebook:execute', args),
  interrupt: (args) => ipcRenderer.invoke('notebook:interrupt', args),
  shutdownKernel: (args) => ipcRenderer.invoke('notebook:shutdownKernel', args),
  onKernelFrame: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: KernelFrameEvent) =>
      callback(payload)
    return subscribeToIpc('notebook:kernelFrame', listener)
  },
  ...(ORCA_DESKTOP_CORE_OWNER_IS_BACKEND
    ? {
        onBackendDisconnected: (callback: () => void) => {
          const listener = (_event: Electron.IpcRendererEvent, state: BackendConnectionStatus) => {
            if (!state.connected) {
              callback()
            }
          }
          return subscribeToIpc(BACKEND_CONNECTION_CHANGED, listener)
        }
      }
    : {})
} satisfies PreloadApi['notebook']
