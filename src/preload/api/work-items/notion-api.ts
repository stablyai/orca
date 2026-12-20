import type {
  NotionGetTaskArgs,
  NotionGetTaskResult,
  NotionListTasksArgs,
  NotionListTasksResult
} from '../../../shared/notion/notion-tasks'
import type {
  NotionAddTaskCommentArgs,
  NotionAddTaskCommentResult,
  NotionUpdateTaskStatusArgs,
  NotionUpdateTaskStatusResult
} from '../../../shared/notion/notion-write-back'
import type {
  NotionConnectArgs,
  NotionConnectionStatus,
  NotionConnectResult
} from '../../../shared/notion/notion-types'
import type {
  NotionDataSourceSchemaResult,
  NotionGetDataSourceSchemaArgs,
  NotionListDataSourcesResult,
  NotionSetTaskMappingArgs,
  NotionSetTaskMappingResult,
  NotionTaskMappings
} from '../../../shared/notion/notion-task-source'

export type NotionApi = {
  connect: (args: NotionConnectArgs) => Promise<NotionConnectResult>
  disconnect: () => Promise<void>
  status: () => Promise<NotionConnectionStatus>
  readStatus: () => Promise<NotionConnectionStatus>
  testConnection: () => Promise<NotionConnectResult>
  listDataSources: () => Promise<NotionListDataSourcesResult>
  listTasks: (args: NotionListTasksArgs) => Promise<NotionListTasksResult>
  getTask: (args: NotionGetTaskArgs) => Promise<NotionGetTaskResult>
  updateTaskStatus: (args: NotionUpdateTaskStatusArgs) => Promise<NotionUpdateTaskStatusResult>
  addTaskComment: (args: NotionAddTaskCommentArgs) => Promise<NotionAddTaskCommentResult>
  getDataSourceSchema: (
    args: NotionGetDataSourceSchemaArgs
  ) => Promise<NotionDataSourceSchemaResult>
  getTaskMappings: () => Promise<NotionTaskMappings>
  setTaskMapping: (args: NotionSetTaskMappingArgs) => Promise<NotionSetTaskMappingResult>
}
