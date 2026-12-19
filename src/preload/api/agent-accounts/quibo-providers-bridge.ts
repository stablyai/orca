import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../../api-types'

export const quiboProvidersApi = {
  getStatus: () => ipcRenderer.invoke('quiboProviders:getStatus')
} satisfies PreloadApi['quiboProviders']
