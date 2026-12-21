import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../../api-types'

export const codaApi = {
  readModelCatalog: () => ipcRenderer.invoke('coda:readModelCatalog')
} satisfies PreloadApi['coda']
