import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../api-types'

export const containerHostsApi = {
  support: () => ipcRenderer.invoke('containerHosts:support'),
  create: (args) => ipcRenderer.invoke('containerHosts:create', args)
} satisfies PreloadApi['containerHosts']
