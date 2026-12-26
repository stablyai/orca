import { ipcRenderer } from 'electron'
import type { LarkTasksApi } from './lark-tasks-api'

export const larkTasksApi: LarkTasksApi = {
  request: (request) => ipcRenderer.invoke('larkTasks:request', request)
}
