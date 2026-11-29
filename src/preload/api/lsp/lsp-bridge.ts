import { ipcRenderer } from 'electron'
import type { LspDiagnosticsEvent, LspStartupFailureEvent } from '../../../shared/lsp-types'
import type { PreloadApi } from '../../api-types'

export const lspApi = {
  getStatus: (args) => ipcRenderer.invoke('lsp:getStatus', args),
  retryServer: (args) => ipcRenderer.invoke('lsp:retryServer', args),
  openDocument: (args) => ipcRenderer.invoke('lsp:openDocument', args),
  changeDocument: (args) => ipcRenderer.invoke('lsp:changeDocument', args),
  closeDocument: (args) => ipcRenderer.invoke('lsp:closeDocument', args),
  completion: (args) => ipcRenderer.invoke('lsp:completion', args),
  hover: (args) => ipcRenderer.invoke('lsp:hover', args),
  definition: (args) => ipcRenderer.invoke('lsp:definition', args),
  references: (args) => ipcRenderer.invoke('lsp:references', args),
  getStats: () => ipcRenderer.invoke('lsp:getStats'),
  onDiagnostics: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: LspDiagnosticsEvent): void =>
      callback(payload)
    ipcRenderer.on('lsp:diagnostics', listener)
    return () => ipcRenderer.removeListener('lsp:diagnostics', listener)
  },
  onStartupFailure: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: LspStartupFailureEvent): void =>
      callback(payload)
    ipcRenderer.on('lsp:startupFailure', listener)
    return () => ipcRenderer.removeListener('lsp:startupFailure', listener)
  }
} satisfies PreloadApi['lsp']
