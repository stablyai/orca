import { ipcRenderer } from 'electron'
import type { ApiKeysApi } from './api-keys-api'

export const apiKeysApi: ApiKeysApi = {
  getStatus: () => ipcRenderer.invoke('apiKeys:getStatus'),
  list: () => ipcRenderer.invoke('apiKeys:listForSettings'),
  add: (args) => ipcRenderer.invoke('apiKeys:add', args),
  update: (args) => ipcRenderer.invoke('apiKeys:update', args),
  delete: (args) => ipcRenderer.invoke('apiKeys:delete', args),
  reveal: (args) => ipcRenderer.invoke('apiKeys:reveal', args),
  copy: (args) => ipcRenderer.invoke('apiKeys:copy', args),
  listAudit: (args) => ipcRenderer.invoke('apiKeys:listAudit', args)
}
