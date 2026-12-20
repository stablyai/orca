import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../../api-types'
import type { NotionConnectArgs } from '../../../shared/notion/notion-types'

export const notionApi = {
  connect: (args: NotionConnectArgs) => ipcRenderer.invoke('notion:connect', args),
  disconnect: () => ipcRenderer.invoke('notion:disconnect'),
  status: () => ipcRenderer.invoke('notion:status'),
  readStatus: () => ipcRenderer.invoke('notion:readStatus'),
  testConnection: () => ipcRenderer.invoke('notion:testConnection')
} satisfies PreloadApi['notion']
