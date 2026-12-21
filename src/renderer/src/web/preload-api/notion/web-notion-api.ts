import type { PreloadApi } from '../../../../../preload/api-types'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'

const NOTION_TIMEOUT_MS = 30_000

function notionCall<TResult>(method: string, params?: unknown) {
  return callRuntimeResult<TResult>(`notion.${method}`, params, NOTION_TIMEOUT_MS)
}

export function createWebNotionApi(): PreloadApi['notion'] {
  return {
    connect: (args) => notionCall('connect', args),
    disconnect: async () => {
      await notionCall('disconnect')
    },
    status: () => notionCall('status'),
    readStatus: () => notionCall('readStatus'),
    testConnection: () => notionCall('testConnection'),
    listDataSources: () => notionCall('listDataSources'),
    listTasks: (args) => notionCall('listTasks', args),
    getTask: (args) => notionCall('getTask', args),
    updateTaskStatus: (args) => notionCall('updateTaskStatus', args),
    addTaskComment: (args) => notionCall('addTaskComment', args),
    getDataSourceSchema: (args) => notionCall('getDataSourceSchema', args),
    listBoardTickets: () => notionCall('listBoardTickets'),
    syncBoardTickets: () => notionCall('syncBoardTickets'),
    getTaskMappings: () => notionCall('getTaskMappings'),
    setTaskMapping: (args) => notionCall('setTaskMapping', args)
  }
}
