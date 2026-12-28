import { ipcRenderer } from 'electron'
import type { LocalTaskApi } from './local-task-api'

export const localTasksApi = {
  list: (args) => ipcRenderer.invoke('localTasks:list', args),
  create: (args) => ipcRenderer.invoke('localTasks:create', args),
  update: (args) => ipcRenderer.invoke('localTasks:update', args),
  delete: (args) => ipcRenderer.invoke('localTasks:delete', args)
} satisfies LocalTaskApi
