import { addTaskComment, updateTaskStatus } from '../../../notion/write-back'
import type {
  NotionAddTaskCommentArgs,
  NotionUpdateTaskStatusArgs
} from '../../../../shared/notion/notion-write-back'
import type { NotionGetTaskArgs, NotionListTasksArgs } from '../../../../shared/notion/notion-tasks'
import type {
  NotionConnectArgs,
  NotionOrganisationArgs
} from '../../../../shared/notion/notion-types'
import type {
  NotionGetDataSourceSchemaArgs,
  NotionSetTaskMappingArgs,
  NotionTaskMappings
} from '../../../../shared/notion/notion-task-source'
import { connect, disconnect, getStatus, testConnection } from '../../../notion/client'
import { getDataSourceSchema, listDataSources } from '../../../notion/data-sources'
import { resolveNotionSlot } from '../../../notion/organisation-connections'
import { getTask, listTasks } from '../../../notion/tasks'
import { listBoardTickets, syncBoardTickets } from '../../../notion/board-sync'
import { readNotionTaskMappings, setNotionTaskMapping } from '../../../notion/task-mapping-store'

export class RuntimeNotionCommands {
  async notionConnect(args: NotionConnectArgs): ReturnType<typeof connect> {
    return connect(args)
  }

  async notionDisconnect(args?: NotionOrganisationArgs): Promise<{ ok: true }> {
    await disconnect(args?.organisationId)
    return { ok: true }
  }

  async notionStatus(args?: NotionOrganisationArgs): Promise<ReturnType<typeof getStatus>> {
    return getStatus(args?.organisationId)
  }

  async notionReadStatus(args?: NotionOrganisationArgs): Promise<ReturnType<typeof getStatus>> {
    return getStatus(args?.organisationId)
  }

  async notionTestConnection(args?: NotionOrganisationArgs): ReturnType<typeof testConnection> {
    return testConnection(args?.organisationId)
  }

  async notionListDataSources(args?: NotionOrganisationArgs): ReturnType<typeof listDataSources> {
    return listDataSources(args?.organisationId)
  }

  async notionGetDataSourceSchema(
    args: NotionGetDataSourceSchemaArgs
  ): ReturnType<typeof getDataSourceSchema> {
    return getDataSourceSchema(args.dataSourceId, args.organisationId)
  }

  async notionListTasks(args: NotionListTasksArgs): ReturnType<typeof listTasks> {
    return listTasks(args)
  }

  async notionListBoardTickets(args?: NotionOrganisationArgs): ReturnType<typeof listBoardTickets> {
    return listBoardTickets(args?.organisationId)
  }

  async notionSyncBoardTickets(args?: NotionOrganisationArgs): ReturnType<typeof syncBoardTickets> {
    return syncBoardTickets(args?.organisationId)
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

  async notionGetTaskMappings(args?: NotionOrganisationArgs): Promise<NotionTaskMappings> {
    return readNotionTaskMappings(await resolveNotionSlot(args?.organisationId))
  }

  async notionSetTaskMapping(
    args: NotionSetTaskMappingArgs
  ): ReturnType<typeof setNotionTaskMapping> {
    return setNotionTaskMapping(args, await resolveNotionSlot(args.organisationId))
  }
}
