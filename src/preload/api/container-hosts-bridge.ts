import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../api-types'

export const containerHostsApi = {
  available: () => ipcRenderer.invoke('containerHosts:available'),
  create: (args) => ipcRenderer.invoke('containerHosts:create', args)
} satisfies PreloadApi['containerHosts']
