import type { NotionConnectArgs, NotionConnectResult } from '../../../shared/notion/notion-types'
import type {
  NotionGetDataSourceSchemaArgs,
  NotionSetTaskMappingArgs
} from '../../../shared/notion/notion-task-source'
import { connect, disconnect, getStatus, testConnection } from '../../notion/client'
import { getDataSourceSchema, listDataSources } from '../../notion/data-sources'
import { listBoardTickets, syncBoardTickets } from '../../notion/board-sync'
import { getTask, listTasks } from '../../notion/tasks'
import { addTaskComment, updateTaskStatus } from '../../notion/write-back'
import type {
  NotionAddTaskCommentArgs,
  NotionUpdateTaskStatusArgs
} from '../../../shared/notion/notion-write-back'
import type { NotionGetTaskArgs, NotionListTasksArgs } from '../../../shared/notion/notion-tasks'
import { readNotionTaskMappings, setNotionTaskMapping } from '../../notion/task-mapping-store'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'

export function registerNotionHandlers(ipc: IpcHandleRegistrar): void {
  ipc.handle('notion:connect', async (_event, args: NotionConnectArgs) => {
    if (typeof args?.token !== 'string') {
      const missing: NotionConnectResult = { ok: false, error: 'An integration token is required.' }
      return missing
    }
    return connect({ token: args.token })
  })
  ipc.handle('notion:disconnect', () => disconnect())
  ipc.handle('notion:status', () => getStatus())
  ipc.handle('notion:readStatus', () => getStatus())
  ipc.handle('notion:testConnection', () => testConnection())
  ipc.handle('notion:listDataSources', () => listDataSources())
  ipc.handle('notion:listTasks', (_event, args: NotionListTasksArgs) => listTasks(args))
  ipc.handle('notion:getTask', (_event, args: NotionGetTaskArgs) => getTask(args))
  ipc.handle('notion:updateTaskStatus', (_event, args: NotionUpdateTaskStatusArgs) =>
    updateTaskStatus(args)
  )
  ipc.handle('notion:addTaskComment', (_event, args: NotionAddTaskCommentArgs) =>
    addTaskComment(args)
  )
  ipc.handle('notion:getDataSourceSchema', (_event, args: NotionGetDataSourceSchemaArgs) =>
    getDataSourceSchema(String(args?.dataSourceId))
  )
  ipc.handle('notion:listBoardTickets', () => listBoardTickets())
  ipc.handle('notion:syncBoardTickets', () => syncBoardTickets())
  ipc.handle('notion:getTaskMappings', () => readNotionTaskMappings())
  ipc.handle('notion:setTaskMapping', (_event, args: NotionSetTaskMappingArgs) =>
    setNotionTaskMapping({ repoId: args?.repoId ?? null, mapping: args?.mapping })
  )
}
