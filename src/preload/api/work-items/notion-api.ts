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
  getDataSourceSchema: (
    args: NotionGetDataSourceSchemaArgs
  ) => Promise<NotionDataSourceSchemaResult>
  getTaskMappings: () => Promise<NotionTaskMappings>
  setTaskMapping: (args: NotionSetTaskMappingArgs) => Promise<NotionSetTaskMappingResult>
}
