import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../../api-types'

export const customGatewayApi = {
  get: () => ipcRenderer.invoke('customGateway:get'),
  save: (update) => ipcRenderer.invoke('customGateway:save', update)
} satisfies PreloadApi['customGateway']
