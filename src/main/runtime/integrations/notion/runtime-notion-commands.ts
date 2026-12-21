import { addTaskComment, updateTaskStatus } from '../../../notion/write-back'
import type {
  NotionAddTaskCommentArgs,
  NotionUpdateTaskStatusArgs
} from '../../../../shared/notion/notion-write-back'
import type { NotionGetTaskArgs, NotionListTasksArgs } from '../../../../shared/notion/notion-tasks'
import type { NotionConnectArgs } from '../../../../shared/notion/notion-types'
import type {
  NotionGetDataSourceSchemaArgs,
  NotionSetTaskMappingArgs,
  NotionTaskMappings
} from '../../../../shared/notion/notion-task-source'
import { connect, disconnect, getStatus, testConnection } from '../../../notion/client'
import { getDataSourceSchema, listDataSources } from '../../../notion/data-sources'
import { getTask, listTasks } from '../../../notion/tasks'
import { listBoardTickets, syncBoardTickets } from '../../../notion/board-sync'
import { readNotionTaskMappings, setNotionTaskMapping } from '../../../notion/task-mapping-store'

export class RuntimeNotionCommands {
  async notionConnect(args: NotionConnectArgs): ReturnType<typeof connect> {
    return connect(args)
  }

  async notionDisconnect(): Promise<{ ok: true }> {
    await disconnect()
    return { ok: true }
  }

  async notionStatus(): Promise<ReturnType<typeof getStatus>> {
    return getStatus()
  }

  async notionReadStatus(): Promise<ReturnType<typeof getStatus>> {
    return getStatus()
  }

  async notionTestConnection(): ReturnType<typeof testConnection> {
    return testConnection()
  }

  async notionListDataSources(): ReturnType<typeof listDataSources> {
    return listDataSources()
  }

  async notionGetDataSourceSchema(
    args: NotionGetDataSourceSchemaArgs
  ): ReturnType<typeof getDataSourceSchema> {
    return getDataSourceSchema(args.dataSourceId)
  }

  async notionListTasks(args: NotionListTasksArgs): ReturnType<typeof listTasks> {
    return listTasks(args)
  }

  async notionListBoardTickets(): ReturnType<typeof listBoardTickets> {
    return listBoardTickets()
  }

  async notionSyncBoardTickets(): ReturnType<typeof syncBoardTickets> {
    return syncBoardTickets()
  }

  async notionUpdateTaskStatus(
    args: NotionUpdateTaskStatusArgs
  ): ReturnType<typeof updateTaskStatus> {
    return updateTaskStatus(args)
  }

  async notionAddTaskComment(args: NotionAddTaskCommentArgs): ReturnType<typeof addTaskComment> {
    return addTaskComment(args)
  }

  async notionGetTask(args: NotionGetTaskArgs): ReturnType<typeof getTask> {
    return getTask(args)
  }

  async notionGetTaskMappings(): Promise<NotionTaskMappings> {
    return readNotionTaskMappings()
  }

  async notionSetTaskMapping(
    args: NotionSetTaskMappingArgs
  ): ReturnType<typeof setNotionTaskMapping> {
    return setNotionTaskMapping(args)
  }
}
