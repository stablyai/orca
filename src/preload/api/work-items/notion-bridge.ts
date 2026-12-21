import type { NotionGetTaskArgs, NotionListTasksArgs } from '../../../shared/notion/notion-tasks'
import type {
  NotionAddTaskCommentArgs,
  NotionUpdateTaskStatusArgs
} from '../../../shared/notion/notion-write-back'
import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../../api-types'
import type { NotionConnectArgs } from '../../../shared/notion/notion-types'
import type {
  NotionGetDataSourceSchemaArgs,
  NotionSetTaskMappingArgs
} from '../../../shared/notion/notion-task-source'

export const notionApi = {
  connect: (args: NotionConnectArgs) => ipcRenderer.invoke('notion:connect', args),
  disconnect: () => ipcRenderer.invoke('notion:disconnect'),
  status: () => ipcRenderer.invoke('notion:status'),
  readStatus: () => ipcRenderer.invoke('notion:readStatus'),
  testConnection: () => ipcRenderer.invoke('notion:testConnection'),
  listDataSources: () => ipcRenderer.invoke('notion:listDataSources'),
  listTasks: (args: NotionListTasksArgs) => ipcRenderer.invoke('notion:listTasks', args),
  getTask: (args: NotionGetTaskArgs) => ipcRenderer.invoke('notion:getTask', args),
  updateTaskStatus: (args: NotionUpdateTaskStatusArgs) =>
    ipcRenderer.invoke('notion:updateTaskStatus', args),
  addTaskComment: (args: NotionAddTaskCommentArgs) =>
    ipcRenderer.invoke('notion:addTaskComment', args),
  getDataSourceSchema: (args: NotionGetDataSourceSchemaArgs) =>
    ipcRenderer.invoke('notion:getDataSourceSchema', args),
  listBoardTickets: () => ipcRenderer.invoke('notion:listBoardTickets'),
  syncBoardTickets: () => ipcRenderer.invoke('notion:syncBoardTickets'),
  getTaskMappings: () => ipcRenderer.invoke('notion:getTaskMappings'),
  setTaskMapping: (args: NotionSetTaskMappingArgs) =>
    ipcRenderer.invoke('notion:setTaskMapping', args)
} satisfies PreloadApi['notion']
