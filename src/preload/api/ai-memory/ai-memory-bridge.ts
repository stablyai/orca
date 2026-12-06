import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../../api-types'

export const aiMemoryApi = {
  getBootstrapSnapshot: () => ipcRenderer.invoke('aiMemory:getBootstrapSnapshot'),
  updateConfig: (patch) => ipcRenderer.invoke('aiMemory:updateConfig', patch),
  getStatus: (input) => ipcRenderer.invoke('aiMemory:getStatus', input ?? {}),
  listProjects: () => ipcRenderer.invoke('aiMemory:listProjects'),
  createProject: (input) => ipcRenderer.invoke('aiMemory:createProject', input),
  linkRepo: (input) => ipcRenderer.invoke('aiMemory:linkRepo', input),
  unlinkRepo: (input) => ipcRenderer.invoke('aiMemory:unlinkRepo', input),
  listPages: (input) => ipcRenderer.invoke('aiMemory:listPages', input),
  readPage: (input) => ipcRenderer.invoke('aiMemory:readPage', input),
  writePage: (input) => ipcRenderer.invoke('aiMemory:writePage', input),
  deletePage: (input) => ipcRenderer.invoke('aiMemory:deletePage', input),
  search: (input) => ipcRenderer.invoke('aiMemory:search', input),
  exportMemory: (input) => ipcRenderer.invoke('aiMemory:exportMemory', input),
  importMemory: (input) => ipcRenderer.invoke('aiMemory:importMemory', input),
  runMaintenance: (input) => ipcRenderer.invoke('aiMemory:runMaintenance', input),
  runSetup: (input) => ipcRenderer.invoke('aiMemory:runSetup', input),
  pickPath: (input) => ipcRenderer.invoke('aiMemory:pickPath', input)
} satisfies PreloadApi['aiMemory']
